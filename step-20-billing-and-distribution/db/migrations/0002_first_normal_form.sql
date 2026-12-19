-- 0002: FIRST NORMAL FORM (1NF)
--
-- Rule: every cell holds ONE value, and there are no repeating groups.
--
-- What breaks it in staging.flat_sales: product_name, category, unit_price
-- and quantity on orders SO-2026-0097, 0098 and 0099 hold LISTS, for example
--   product_name 'Basmati Rice 5kg, Chickpeas 1kg'   quantity '2, 4'
-- You can't total, sort or join on a value hidden inside a list.
--
-- Fix: one row per order LINE. A list cell becomes several rows, and the four
-- list columns are split side by side so the 1st product keeps the 1st
-- category, 1st price and 1st quantity. Prices and quantities become real
-- numbers now that each cell holds one value.
-- The repeated customer and product details are still here: 2NF and 3NF
-- remove those.

CREATE TABLE staging.sales_1nf (
  org_id          text          NOT NULL,
  order_number    text          NOT NULL,
  line_no         integer       NOT NULL,  -- 1, 2, 3 ... within one order
  order_date      date          NOT NULL,
  customer_name   text          NOT NULL,
  customer_email  text          NOT NULL,
  customer_city   text          NOT NULL,
  product_name    text          NOT NULL,
  category        text          NOT NULL,
  unit_price      numeric(10,2) NOT NULL,
  quantity        integer       NOT NULL,
  -- One line of one order of one company: the company is part of the key.
  PRIMARY KEY (org_id, order_number, line_no)
);

INSERT INTO staging.sales_1nf
  (org_id, order_number, line_no, order_date, customer_name, customer_email, customer_city,
   product_name, category, unit_price, quantity)
SELECT f.org_id,
       f.order_number,
       -- Number the lines of each order in spreadsheet order (row, then position in the list).
       row_number() OVER (PARTITION BY f.org_id, f.order_number ORDER BY f.row_id, item.pos)::integer,
       f.order_date,
       f.customer_name,
       f.customer_email,
       f.customer_city,
       trim(item.product_name),
       trim(item.category),
       trim(item.unit_price)::numeric(10,2),
       trim(item.quantity)::integer
FROM staging.flat_sales f
-- unnest() with several arrays walks them in step: element 1 of each, then element 2, ...
-- A one-value cell is just a list of one, so ordinary rows pass through unchanged.
CROSS JOIN LATERAL unnest(
  string_to_array(f.product_name, ','),
  string_to_array(f.category,     ','),
  string_to_array(f.unit_price,   ','),
  string_to_array(f.quantity,     ',')
) WITH ORDINALITY AS item (product_name, category, unit_price, quantity, pos);
