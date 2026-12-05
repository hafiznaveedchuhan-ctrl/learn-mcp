-- 0004: THIRD NORMAL FORM (3NF): the final design the tools will use.
--
-- Rule: (2NF, and) no non-key column depends on another NON-key column.
-- Each fact is stored once, in the table it describes.
--
-- What breaks it in the 2NF tables:
--   orders_2nf:      customer_name and customer_city depend on customer_email,
--                    not on the order. This is where Ayesha General Store has
--                    TWO cities (Lahore on old orders, Islamabad on new ones).
--   order_lines_2nf: category depends on product_name, not on the line.
--
-- Fix: customers, categories and products get their own tables, and orders
-- and order lines point at them by key.
--
-- The company is part of EVERY key (book lesson 19.7): every primary key starts
-- with org_id, and every foreign key carries org_id. A row can therefore only
-- point at a row of the SAME company: Postgres refuses anything else.

CREATE TABLE public.categories (
  org_id       text   NOT NULL,
  category_id  bigint GENERATED ALWAYS AS IDENTITY,
  name         text   NOT NULL CHECK (btrim(name) <> ''),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)                       -- one "Grocery" per company
);

CREATE TABLE public.products (
  org_id       text          NOT NULL,
  product_id   bigint        GENERATED ALWAYS AS IDENTITY,
  name         text          NOT NULL CHECK (btrim(name) <> ''),
  category_id  bigint        NOT NULL,
  price        numeric(10,2) NOT NULL CHECK (price >= 0),  -- the CURRENT catalog price
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES public.categories (org_id, category_id)
);

CREATE TABLE public.customers (
  org_id       text   NOT NULL,
  customer_id  bigint GENERATED ALWAYS AS IDENTITY,
  name         text   NOT NULL CHECK (btrim(name) <> ''),
  email        text   NOT NULL CHECK (position('@' IN email) > 1),
  city         text   NOT NULL CHECK (btrim(city) <> ''),     -- ONE city per customer
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)                      -- an email is one customer within a company
);

CREATE TABLE public.orders (
  org_id        text   NOT NULL,
  order_id      bigint GENERATED ALWAYS AS IDENTITY,
  order_number  text   NOT NULL,
  order_date    date   NOT NULL,
  customer_id   bigint NOT NULL,
  PRIMARY KEY (org_id, order_id),
  UNIQUE (org_id, order_number),
  FOREIGN KEY (org_id, customer_id) REFERENCES public.customers (org_id, customer_id)
);

CREATE TABLE public.order_items (
  org_id      text          NOT NULL,
  order_id    bigint        NOT NULL,
  line_no     integer       NOT NULL CHECK (line_no > 0),
  product_id  bigint        NOT NULL,
  quantity    integer       NOT NULL CHECK (quantity > 0),
  -- A COPY ON PURPOSE: the price on THIS sale. products.price is today's
  -- price and will change; an old invoice must not change with it.
  unit_price  numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, line_no),
  FOREIGN KEY (org_id, order_id)   REFERENCES public.orders (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES public.products (org_id, product_id)
);

-- Move the data, one table at a time.

INSERT INTO public.categories (org_id, name)
SELECT DISTINCT org_id, category
FROM staging.order_lines_2nf
ORDER BY org_id, category;

-- A product's current price is the price on its LATEST sale.
INSERT INTO public.products (org_id, name, category_id, price)
SELECT DISTINCT ON (l.org_id, l.product_name)
       l.org_id, l.product_name, c.category_id, l.unit_price
FROM staging.order_lines_2nf l
JOIN staging.orders_2nf o ON o.org_id = l.org_id AND o.order_number = l.order_number
JOIN public.categories c  ON c.org_id = l.org_id AND c.name = l.category
ORDER BY l.org_id, l.product_name, o.order_date DESC, l.order_number DESC;

-- A customer's name and city are the ones on their LATEST order. For Ayesha
-- General Store that is Islamabad: the business told us she moved in July.
INSERT INTO public.customers (org_id, name, email, city)
SELECT DISTINCT ON (org_id, customer_email)
       org_id, customer_name, customer_email, customer_city
FROM staging.orders_2nf
ORDER BY org_id, customer_email, order_date DESC, order_number DESC;

INSERT INTO public.orders (org_id, order_number, order_date, customer_id)
SELECT o.org_id, o.order_number, o.order_date, c.customer_id
FROM staging.orders_2nf o
JOIN public.customers c ON c.org_id = o.org_id AND c.email = o.customer_email
ORDER BY o.org_id, o.order_date, o.order_number;

-- unit_price comes from the line, NOT from products: the price on that sale.
INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
SELECT l.org_id, o.order_id, l.line_no, p.product_id, l.quantity, l.unit_price
FROM staging.order_lines_2nf l
JOIN public.orders o   ON o.org_id = l.org_id AND o.order_number = l.order_number
JOIN public.products p ON p.org_id = l.org_id AND p.name = l.product_name;
