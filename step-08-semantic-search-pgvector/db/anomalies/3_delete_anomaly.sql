-- DELETE ANOMALY: removing one fact (an order line) also removes other facts
-- that were only stored on that row (a product and its price, a customer).
-- Gwadar Fresh cancels order SO-2026-0100, its only order, the only Saffron sale.
-- Run with: npm run db:query:dev -- db/anomalies/3_delete_anomaly.sql
-- (inside BEGIN ... ROLLBACK: nothing is saved)

-- (a) Before: what do we know about Saffron and about Gwadar Fresh?
SELECT row_id, order_number, customer_name, customer_email, product_name, unit_price
FROM staging.flat_sales
WHERE org_id = 'demo-company'
  AND (product_name LIKE '%Saffron%' OR customer_name = 'Gwadar Fresh');

-- (b) The order is cancelled, so its line is deleted.
DELETE FROM staging.flat_sales
WHERE org_id = 'demo-company'
  AND order_number = 'SO-2026-0100';

-- (c) After: do we still know Saffron's price?
SELECT product_name, unit_price
FROM staging.flat_sales
WHERE org_id = 'demo-company'
  AND product_name LIKE '%Saffron%';

-- (d) After: do we still know Gwadar Fresh's email and city?
SELECT customer_name, customer_email, customer_city
FROM staging.flat_sales
WHERE org_id = 'demo-company'
  AND customer_name = 'Gwadar Fresh';
