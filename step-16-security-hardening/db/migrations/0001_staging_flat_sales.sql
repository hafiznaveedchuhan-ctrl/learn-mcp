-- 0001: the flat sales spreadsheet, loaded as-is into a staging schema.
--
-- This is the "before" picture of step 05: one row per order line, with the
-- customer's details and the product's details typed again on every row, the
-- way Stockroom's customers keep their sales history today. Prompt 5
-- normalizes it into customers, categories, products, orders and order_items.
--
-- Every row belongs to the fixed demo company 'demo-company' (org_id). Fixed,
-- not random, so every branch and every test run gets exactly the same rows,
-- and the seed script can copy them by name. No D1 organization has this id,
-- so no sign-in token can ever carry it: nobody sees these rows directly.

CREATE SCHEMA staging;

-- Deliberately weak: it mirrors the spreadsheet. The only rule is NOT NULL,
-- because a spreadsheet row always has every column filled in. unit_price and
-- quantity are text, as in the CSV export, because some cells hold a list.
CREATE TABLE staging.flat_sales (
  row_id          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,  -- the spreadsheet row number
  org_id          text NOT NULL,  -- the company that owns the row (even here)
  order_number    text NOT NULL,  -- e.g. SO-2026-0001
  order_date      date NOT NULL,
  customer_name   text NOT NULL,  -- repeated on every row of every order
  customer_email  text NOT NULL,  -- repeated
  customer_city   text NOT NULL,  -- repeated (and not always the same: see Ayesha)
  product_name    text NOT NULL,  -- repeated; a few cells hold several products
  category        text NOT NULL,  -- repeated
  unit_price      text NOT NULL,  -- "1850.00", or "1850.00, 420.00" in a list cell
  quantity        text NOT NULL   -- "2", or "2, 4" in a list cell
);

-- The last 12 full months of sales (2025-12-01 to 2026-11-30, nothing in the
-- future), generated the same way every time (no random()).
-- 96 orders, each with 1 to 3 lines: 192 rows.
WITH customers (c_id, name, email, city) AS (
  VALUES
    (1, 'Karachi Foods',           'orders@karachifoods.example',    'Karachi'),
    (2, 'Lahore Mart',             'buying@lahoremart.example',      'Lahore'),
    (3, 'Ayesha General Store',    'ayesha@ayeshastore.example',     'Lahore'),
    (4, 'Peshawar Traders',        'info@peshawartraders.example',   'Peshawar'),
    (5, 'Quetta Wholesale',        'sales@quettawholesale.example',  'Quetta'),
    (6, 'Multan Kiryana',          'owner@multankiryana.example',    'Multan'),
    (7, 'Faisalabad Cash & Carry', 'accounts@fsdcashcarry.example',  'Faisalabad'),
    (8, 'Hyderabad Superstore',    'purchase@hydsuperstore.example', 'Hyderabad')
),
products (p_id, name, category, price) AS (
  VALUES
    (1,  'Basmati Rice 5kg',      'Grocery',       1850.00),
    (2,  'Cooking Oil 5L',        'Grocery',       2300.00),
    (3,  'Black Tea 950g',        'Beverages',     1650.00),
    (4,  'Mango Juice 1L x12',    'Beverages',     2400.00),
    (5,  'Dishwash Liquid 750ml', 'Household',      450.00),
    (6,  'Laundry Powder 2kg',    'Household',      980.00),
    (7,  'Hand Soap x6',          'Personal Care',  720.00),
    (8,  'Shampoo 400ml',         'Personal Care',  890.00),
    (9,  'Chickpeas 1kg',         'Grocery',        420.00),
    (10, 'Bottled Water 1.5L x6', 'Beverages',      600.00)
),
orders AS (
  SELECT n,
         'SO-2026-' || lpad(n::text, 4, '0')       AS order_number,
         DATE '2025-12-01' + ((n - 1) * 364 / 95)  AS order_date,  -- 2025-12-01 .. 2026-11-30
         ((n * 5) % 8) + 1                         AS c_id         -- every customer, in turn
  FROM generate_series(1, 96) AS n
),
lines AS (
  SELECT o.*, k,
         ((o.n * 3 + k * 7) % 10) + 1 AS p_id,  -- different products within one order
         1 + ((o.n + k) % 5) * 2      AS qty    -- 1, 3, 5, 7 or 9
  FROM orders o
  CROSS JOIN LATERAL generate_series(1, 1 + o.n % 3) AS k
)
INSERT INTO staging.flat_sales
  (org_id, order_number, order_date, customer_name, customer_email, customer_city,
   product_name, category, unit_price, quantity)
SELECT 'demo-company',
       l.order_number,
       l.order_date,
       c.name,
       c.email,
       -- Ayesha General Store moved to Islamabad in July. New orders were typed
       -- with the new city; nobody fixed the old rows. Same email, two cities.
       CASE WHEN c.c_id = 3 AND l.order_date >= DATE '2026-07-01' THEN 'Islamabad' ELSE c.city END,
       p.name,
       p.category,
       -- Cooking oil got dearer in July: a real price change, not a mistake.
       (CASE WHEN p.p_id = 2 AND l.order_date >= DATE '2026-07-01' THEN 2450.00 ELSE p.price END)::numeric(10, 2)::text,
       l.qty::text
FROM lines l
JOIN customers c USING (c_id)
JOIN products p USING (p_id)
ORDER BY l.n, l.k;

-- Rows typed in later by hand.
INSERT INTO staging.flat_sales
  (org_id, order_number, order_date, customer_name, customer_email, customer_city,
   product_name, category, unit_price, quantity)
VALUES
  -- Several products squeezed into one cell (breaks first normal form).
  ('demo-company', 'SO-2026-0097', DATE '2026-03-14', 'Karachi Foods', 'orders@karachifoods.example', 'Karachi',
   'Basmati Rice 5kg, Chickpeas 1kg', 'Grocery, Grocery', '1850.00, 420.00', '2, 4'),
  ('demo-company', 'SO-2026-0098', DATE '2026-06-20', 'Lahore Mart', 'buying@lahoremart.example', 'Lahore',
   'Black Tea 950g, Mango Juice 1L x12, Bottled Water 1.5L x6', 'Beverages, Beverages, Beverages',
   '1650.00, 2400.00, 600.00', '3, 1, 5'),
  ('demo-company', 'SO-2026-0099', DATE '2026-10-05', 'Multan Kiryana', 'owner@multankiryana.example', 'Multan',
   'Dishwash Liquid 750ml, Hand Soap x6', 'Household, Personal Care', '450.00, 720.00', '6, 2'),
  -- The ONLY row for customer Gwadar Fresh and the ONLY sale of Saffron 10g:
  -- delete this one row and both facts are gone (the delete anomaly).
  ('demo-company', 'SO-2026-0100', DATE '2026-11-18', 'Gwadar Fresh', 'orders@gwadarfresh.example', 'Gwadar',
   'Saffron 10g', 'Grocery', '3200.00', '1');
