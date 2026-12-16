-- INSERT ANOMALY: we can't record one fact without inventing others.
-- Stockroom adds a new product, Green Tea 250g at 780, before anyone orders it.
-- The flat table has no place for a product on its own: every row is an
-- order line, so it demands an order number, a date and a customer.
-- Run with: npm run db:query:dev -- db/anomalies/2_insert_anomaly.sql
-- (inside BEGIN ... ROLLBACK: nothing is saved)

INSERT INTO staging.flat_sales (org_id, product_name, category, unit_price)
VALUES ('demo-company', 'Green Tea 250g', 'Beverages', '780.00');
