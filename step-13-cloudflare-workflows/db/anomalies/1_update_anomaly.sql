-- UPDATE ANOMALY: one fact (a customer's city) is stored on many rows, so a
-- change that misses some rows leaves the table contradicting itself.
-- Run with: npm run db:query:dev -- db/anomalies/1_update_anomaly.sql
-- (inside BEGIN ... ROLLBACK: nothing is saved)

-- (a) Already in the data: customers whose ONE email shows MORE THAN ONE city.
SELECT customer_email,
       string_agg(DISTINCT customer_city, ', ') AS cities,
       count(*)                                 AS rows
FROM staging.flat_sales
WHERE org_id = 'demo-company'
GROUP BY customer_email
HAVING count(DISTINCT customer_city) > 1;

-- (b) Make it happen again: Karachi Foods moves to Hyderabad, and the clerk
--     fixes only the FIRST of its rows.
UPDATE staging.flat_sales
SET customer_city = 'Hyderabad'
WHERE row_id = (SELECT min(row_id)
                FROM staging.flat_sales
                WHERE org_id = 'demo-company'
                  AND customer_email = 'orders@karachifoods.example');

-- (c) Now: how many of Karachi Foods' rows say each city?
SELECT customer_city, count(*) AS rows
FROM staging.flat_sales
WHERE org_id = 'demo-company'
  AND customer_email = 'orders@karachifoods.example'
GROUP BY customer_city
ORDER BY rows DESC;
