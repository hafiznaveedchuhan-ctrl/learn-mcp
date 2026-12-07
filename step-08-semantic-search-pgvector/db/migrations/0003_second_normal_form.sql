-- 0003: SECOND NORMAL FORM (2NF)
--
-- Rule: (1NF, and) every non-key column depends on the WHOLE key, not on
-- just part of it.
--
-- What breaks it in staging.sales_1nf: the key is (org_id, order_number,
-- line_no). order_date, customer_name, customer_email and customer_city
-- depend on the ORDER alone (org_id, order_number): line_no adds nothing.
-- So they are repeated on every line of an order, and could disagree.
--
-- Fix: split the table in two.
--   orders_2nf       one row per order: the facts about the order
--   order_lines_2nf  one row per line:  the facts about that line
-- The lines point at their order with a foreign key that includes org_id.
-- Still left for 3NF: the customer's name and city depend on the customer
-- email, and the category depends on the product name.

CREATE TABLE staging.orders_2nf (
  org_id          text NOT NULL,
  order_number    text NOT NULL,
  order_date      date NOT NULL,
  customer_name   text NOT NULL,
  customer_email  text NOT NULL,
  customer_city   text NOT NULL,
  PRIMARY KEY (org_id, order_number)
);

CREATE TABLE staging.order_lines_2nf (
  org_id        text          NOT NULL,
  order_number  text          NOT NULL,
  line_no       integer       NOT NULL,
  product_name  text          NOT NULL,
  category      text          NOT NULL,
  unit_price    numeric(10,2) NOT NULL,
  quantity      integer       NOT NULL,
  PRIMARY KEY (org_id, order_number, line_no),
  FOREIGN KEY (org_id, order_number) REFERENCES staging.orders_2nf (org_id, order_number)
);

-- DISTINCT: the order's facts were repeated on each of its lines; keep them once.
-- (If one order's lines disagreed, this would give two rows and the primary
-- key would refuse it: the migration would fail instead of hiding the conflict.)
INSERT INTO staging.orders_2nf (org_id, order_number, order_date, customer_name, customer_email, customer_city)
SELECT DISTINCT org_id, order_number, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

INSERT INTO staging.order_lines_2nf (org_id, order_number, line_no, product_name, category, unit_price, quantity)
SELECT org_id, order_number, line_no, product_name, category, unit_price, quantity
FROM staging.sales_1nf;
