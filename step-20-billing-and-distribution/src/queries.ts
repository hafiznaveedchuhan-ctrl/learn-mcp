/**
 * EVERY business SQL statement the Worker runs, in one registry.
 *
 * Rules (checked by the tests, and from phase D by a query check that reads
 * this object):
 *   - Fixed text only. Values always arrive as parameters ($1, $2, ...); the
 *     model never sends SQL and a value can never change what a query does.
 *   - $1 is ALWAYS the caller's company (org_id), from the verified token, and
 *     every business table in a statement is filtered or joined on org_id.
 *     Three step 20 statements are the only exceptions, because they read no
 *     business table: stripeEventInsert (an event id, a table with no company
 *     data) and the webhook's two narrow lookups billingOrgForSession and
 *     billingOrgForSubscription ($1 is the Stripe id; the SECURITY DEFINER
 *     function returns only the company that the server itself recorded).
 *   - Optional filters use the "($n::type IS NULL OR ...)" form, so one fixed
 *     statement serves every combination of filters.
 *
 * Revenue is always quantity * the unit price OF EACH SALE (order_items),
 * never today's catalog price, so past months never change when a price does.
 */

const LINE_TOTAL = "i.quantity * i.unit_price";
const JOIN_ITEMS = "JOIN public.order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id";
const JOIN_PRODUCT = "JOIN public.products p ON p.org_id = i.org_id AND p.product_id = i.product_id";
/** Optional date range on orders: $2 = from, $3 = to (inclusive), both may be null. */
const IN_RANGE = "($2::date IS NULL OR o.order_date >= $2::date) AND ($3::date IS NULL OR o.order_date <= $3::date)";

export const QUERIES = {
  // --- Shared by answer_business_question and get_sales_summary ------------
  // Params: $1 org, $2 from, $3 to.
  revenueByMonth: `
    SELECT to_char(o.order_date, 'YYYY-MM')       AS month,
           count(DISTINCT o.order_id)::int         AS orders,
           round(sum(${LINE_TOTAL}), 2)::float8    AS revenue
    FROM public.orders o ${JOIN_ITEMS}
    WHERE o.org_id = $1 AND ${IN_RANGE}
    GROUP BY 1 ORDER BY 1`,

  // Params: $1 org, $2 from, $3 to, $4 limit.
  revenueByProduct: `
    SELECT p.name AS product, sum(i.quantity)::int AS units, round(sum(${LINE_TOTAL}), 2)::float8 AS revenue
    FROM public.orders o ${JOIN_ITEMS} ${JOIN_PRODUCT}
    WHERE o.org_id = $1 AND ${IN_RANGE}
    GROUP BY p.product_id, p.name
    ORDER BY revenue DESC, product
    LIMIT $4`,

  // Params: $1 org, $2 from, $3 to, $4 limit.
  revenueByCustomer: `
    SELECT c.name AS customer, c.city, count(DISTINCT o.order_id)::int AS orders,
           round(sum(${LINE_TOTAL}), 2)::float8 AS spend
    FROM public.customers c
    JOIN public.orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
    ${JOIN_ITEMS}
    WHERE c.org_id = $1 AND ${IN_RANGE}
    GROUP BY c.customer_id, c.name, c.city
    ORDER BY spend DESC, customer
    LIMIT $4`,

  // Params: $1 org, $2 from, $3 to.
  salesTotals: `
    SELECT count(DISTINCT o.order_id)::int                    AS orders,
           coalesce(round(sum(${LINE_TOTAL}), 2), 0)::float8  AS revenue
    FROM public.orders o ${JOIN_ITEMS}
    WHERE o.org_id = $1 AND ${IN_RANGE}`,

  // --- answer_business_question only -----------------------------------------
  // Params: $1 org.
  revenueByCategory: `
    SELECT cat.name AS category, sum(i.quantity)::int AS units, round(sum(${LINE_TOTAL}), 2)::float8 AS revenue
    FROM public.order_items i ${JOIN_PRODUCT}
    JOIN public.categories cat ON cat.org_id = p.org_id AND cat.category_id = p.category_id
    WHERE i.org_id = $1
    GROUP BY cat.category_id, cat.name
    ORDER BY revenue DESC, category`,

  // Params: $1 org.
  customersByCity: `
    SELECT city, count(*)::int AS customers
    FROM public.customers
    WHERE org_id = $1
    GROUP BY city ORDER BY customers DESC, city`,

  // Params: $1 org.
  averageOrderValue: `
    WITH totals AS (
      SELECT o.order_id, sum(${LINE_TOTAL}) AS total
      FROM public.orders o ${JOIN_ITEMS}
      WHERE o.org_id = $1
      GROUP BY o.order_id
    )
    SELECT count(*)::int                                AS orders,
           coalesce(round(sum(total), 2), 0)::float8    AS revenue,
           coalesce(round(avg(total), 2), 0)::float8    AS average_order_value
    FROM totals`,

  // Params: $1 org, $2 month (YYYY-MM).
  monthSummary: `
    SELECT $2::text                                         AS month,
           count(DISTINCT o.order_id)::int                  AS orders,
           count(DISTINCT o.customer_id)::int               AS customers,
           coalesce(round(sum(${LINE_TOTAL}), 2), 0)::float8 AS revenue
    FROM public.orders o ${JOIN_ITEMS}
    WHERE o.org_id = $1
      AND date_trunc('month', o.order_date) = to_date($2, 'YYYY-MM')`,

  // Params: $1 org, $2 month (YYYY-MM), $3 limit.
  topProductsInMonth: `
    SELECT p.name AS product, sum(i.quantity)::int AS units, round(sum(${LINE_TOTAL}), 2)::float8 AS revenue
    FROM public.orders o ${JOIN_ITEMS} ${JOIN_PRODUCT}
    WHERE o.org_id = $1
      AND date_trunc('month', o.order_date) = to_date($2, 'YYYY-MM')
    GROUP BY p.product_id, p.name
    ORDER BY revenue DESC, product
    LIMIT $3`,

  // Params: $1 org, $2 days. Measured from the company's LATEST order, not
  // from today, so the answer is the same whenever it is asked.
  customersWithoutRecentOrders: `
    WITH last_orders AS (
      SELECT c.name, c.city, max(o.order_date) AS last_order
      FROM public.customers c
      JOIN public.orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
      WHERE c.org_id = $1
      GROUP BY c.customer_id, c.name, c.city
    ),
    latest AS (SELECT max(order_date) AS day FROM public.orders WHERE org_id = $1)
    SELECT l.name AS customer, l.city,
           to_char(l.last_order, 'YYYY-MM-DD')    AS last_order,
           (latest.day - l.last_order)::int       AS days_before_latest_order
    FROM last_orders l, latest
    WHERE l.last_order < latest.day - $2::int
    ORDER BY l.last_order, customer`,

  // Params: $1 org.
  priceHistory: `
    SELECT p.name AS product, p.price::float8 AS current_price,
           array_agg(DISTINCT i.unit_price ORDER BY i.unit_price)::text[] AS sold_at
    FROM public.products p
    JOIN public.order_items i ON i.org_id = p.org_id AND i.product_id = p.product_id
    WHERE p.org_id = $1
    GROUP BY p.product_id, p.name, p.price
    HAVING count(DISTINCT i.unit_price) > 1 OR bool_or(i.unit_price <> p.price)
    ORDER BY product`,

  // --- list_orders -----------------------------------------------------------
  // Params: $1 org, $2 from, $3 to, $4 customer ILIKE pattern, $5 product
  // ILIKE pattern, $6 cursor date, $7 cursor order_id, $8 rows to fetch.
  // Keyset pagination: newest first, by (order_date, order_id), never OFFSET,
  // so a page never repeats or skips a row even when dates are equal.
  listOrders: `
    WITH page AS (
      SELECT o.order_id, o.order_number, o.order_date, c.name AS customer, c.city
      FROM public.orders o
      JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
      WHERE o.org_id = $1
        AND ${IN_RANGE}
        AND ($4::text IS NULL OR c.name ILIKE $4::text ESCAPE '\\')
        AND ($5::text IS NULL OR EXISTS (
              SELECT 1
              FROM public.order_items fi
              JOIN public.products fp ON fp.org_id = fi.org_id AND fp.product_id = fi.product_id
              WHERE fi.org_id = o.org_id AND fi.order_id = o.order_id AND fp.name ILIKE $5::text ESCAPE '\\'))
        AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::bigint))
      ORDER BY o.order_date DESC, o.order_id DESC
      LIMIT $8
    )
    SELECT p.order_id::text                         AS order_id,
           p.order_number,
           to_char(p.order_date, 'YYYY-MM-DD')      AS order_date,
           p.customer,
           p.city,
           count(i.line_no)::int                    AS lines,
           round(sum(${LINE_TOTAL}), 2)::float8     AS total
    FROM page p
    JOIN public.order_items i ON i.org_id = $1 AND i.order_id = p.order_id
    GROUP BY p.order_id, p.order_number, p.order_date, p.customer, p.city
    ORDER BY p.order_date DESC, p.order_id DESC`,

  // --- create_order (one transaction, src/orders.ts) ------------------------
  // Params: $1 org. Two orders for the same company wait for each other here,
  // so they can't both take the same next order number. The lock ends with
  // the transaction. (60606 is this app's lock class; hashtext picks the company.)
  lockCompanyOrders: "SELECT pg_advisory_xact_lock(60606, hashtext($1))",

  // Params: $1 org, $2 year (YYYY). The next free number in SO-<year>-<NNNN>.
  nextOrderNumber: `
    SELECT 'SO-' || $2::text || '-' ||
           lpad((coalesce(max(substring(order_number FROM '^SO-[0-9]{4}-([0-9]+)$')::int), 0) + 1)::text, 4, '0')
             AS order_number
    FROM public.orders
    WHERE org_id = $1 AND order_number LIKE 'SO-' || $2::text || '-%'`,

  // Step 11 (0013): the order a draft was already saved as, if any. Run AFTER
  // lockCompanyOrders, so two submits of one draft can't both miss it.
  // Params: $1 org, $2 draft id (uuid).
  orderByDraft: `
    SELECT o.order_id::text AS order_id, o.order_number, o.order_date::text AS order_date, c.name AS customer
    FROM public.orders o
    JOIN public.customers c ON c.org_id = $1 AND c.customer_id = o.customer_id
    WHERE o.org_id = $1 AND o.source_draft_id = $2::uuid`,

  // Step 12 (0014): the order an import row was already saved as, if any. Run
  // AFTER lockCompanyOrders, so two deliveries of one message can't both miss it.
  // Params: $1 org, $2 import id (uuid), $3 row number.
  orderByImportRow: `
    SELECT o.order_number
    FROM public.orders o
    WHERE o.org_id = $1 AND o.source_import_id = $2::uuid AND o.source_import_row = $3::int`,

  // --- bulk imports (step 12, 0014) ---------------------------------------------
  // Params: $1 org, $2 import id, $3 user, $4 total rows.
  importInsert: `
    INSERT INTO public.imports (org_id, import_id, user_id, total_rows)
    SELECT $1, $2::uuid, $3, $4::int`,

  // The import a queue message belongs to, only if it is THIS company's AND was
  // started by THIS user. Params: $1 org, $2 import id, $3 user.
  importForWorker: `
    SELECT status, total_rows
    FROM public.imports
    WHERE org_id = $1 AND import_id = $2::uuid AND user_id = $3`,

  // Stops an import for good (no more batches are written). Only a running
  // import changes, so the first reason recorded is kept.
  // Params: $1 org, $2 import id, $3 reason, $4 the user who started it.
  importRefuse: `
    UPDATE public.imports SET status = 'refused', refused_reason = $3
    WHERE org_id = $1 AND import_id = $2::uuid AND user_id = $4 AND status = 'running'`,

  // One failed row, recorded once: a redelivered message adds nothing.
  // Params: $1 org, $2 import id, $3 row number, $4 reason.
  importRowError: `
    INSERT INTO public.import_row_errors (org_id, import_id, row_no, reason)
    SELECT $1, $2::uuid, $3::int, $4
    ON CONFLICT (import_id, row_no) DO NOTHING`,

  // Is this row already settled (an order, or a recorded failure)?
  // Params: $1 org, $2 import id, $3 row number.
  importRowSettled: `
    SELECT EXISTS (
      SELECT 1 FROM public.orders
      WHERE org_id = $1 AND source_import_id = $2::uuid AND source_import_row = $3::int
    ) OR EXISTS (
      SELECT 1 FROM public.import_row_errors
      WHERE org_id = $1 AND import_id = $2::uuid AND row_no = $3::int
    ) AS settled`,

  // Progress, COUNTED (never a counter a redelivery could add to twice).
  // Params: $1 org, $2 import id.
  importStatus: `
    SELECT i.status, i.total_rows, i.refused_reason,
           (SELECT count(*)::int FROM public.orders o
             WHERE o.org_id = $1 AND o.source_import_id = i.import_id) AS rows_done,
           (SELECT count(*)::int FROM public.import_row_errors e
             WHERE e.org_id = $1 AND e.import_id = i.import_id) AS rows_failed
    FROM public.imports i
    WHERE i.org_id = $1 AND i.import_id = $2::uuid`,

  // The first failures, in row order. Params: $1 org, $2 import id, $3 limit.
  importFailures: `
    SELECT row_no, reason
    FROM public.import_row_errors
    WHERE org_id = $1 AND import_id = $2::uuid
    ORDER BY row_no
    LIMIT $3`,

  // Step 19: the dashboard's "My recent imports" table. Only THIS user's imports
  // in THIS company, newest first, with progress COUNTED as in importStatus.
  // Params: $1 org, $2 user, $3 limit.
  recentImports: `
    SELECT to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') AS started,
           i.status, i.total_rows,
           (SELECT count(*)::int FROM public.orders o
             WHERE o.org_id = $1 AND o.source_import_id = i.import_id) AS rows_done,
           (SELECT count(*)::int FROM public.import_row_errors e
             WHERE e.org_id = $1 AND e.import_id = i.import_id) AS rows_failed
    FROM public.imports i
    WHERE i.org_id = $1 AND i.user_id = $2
    ORDER BY i.created_at DESC
    LIMIT $3`,

  // Step 11: the lines of one order, to return an order that already exists.
  // Params: $1 org, $2 order_id.
  orderLines: `
    SELECT p.name AS product, i.quantity, i.unit_price::float8 AS unit_price,
           round(i.quantity * i.unit_price, 2)::float8 AS line_total
    FROM public.order_items i
    JOIN public.products p ON p.org_id = $1 AND p.product_id = i.product_id
    WHERE i.org_id = $1 AND i.order_id = $2::bigint
    ORDER BY i.line_no`,

  // Params: $1 org, $2 order_number, $3 order_date, $4 customer email,
  // $5 source draft id (uuid, step 11 submit_draft) or NULL (create_order),
  // $6 source import id (uuid) and $7 its row number (step 12 imports) or NULL.
  // Inserts the header only if the email is one of THIS company's customers:
  // no row comes back for an unknown email or another company's customer.
  insertOrder: `
    INSERT INTO public.orders (org_id, order_number, order_date, customer_id, source_draft_id, source_import_id, source_import_row)
    SELECT $1, $2, $3::date, c.customer_id, $5::uuid, $6::uuid, $7::int
    FROM public.customers c
    WHERE c.org_id = $1 AND lower(c.email) = lower($4::text)
    RETURNING order_id::text AS order_id,
              (SELECT name FROM public.customers WHERE org_id = $1 AND lower(email) = lower($4::text)) AS customer`,

  // Params: $1 org, $2 order_id, $3 line_no, $4 product name, $5 quantity.
  // unit_price is COPIED from the product's current price at this moment
  // (the step-05 design), never taken from the model. No row comes back for a
  // product that isn't in THIS company's catalog.
  insertOrderItem: `
    INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
    SELECT $1, $2::bigint, $3::int, p.product_id, $5::int, p.price
    FROM public.products p
    WHERE p.org_id = $1 AND p.name = $4::text
    RETURNING unit_price::float8 AS unit_price, round(quantity * unit_price, 2)::float8 AS line_total`,

  // --- open_order_form (step 09, Phase E): the form's drop-down choices -------
  // Params: $1 org, $2 limit. One row past the limit tells the tool the list was cut.
  orderFormCustomers: "SELECT name AS customer, email, city FROM public.customers WHERE org_id = $1 ORDER BY name LIMIT $2",

  // Params: $1 org, $2 limit.
  orderFormProducts: "SELECT name AS product, price::float8 AS price FROM public.products WHERE org_id = $1 ORDER BY name LIMIT $2",

  // --- compare_designs -------------------------------------------------------
  // Params: $1 org (each).
  flatCustomerCities: `
    SELECT customer_email AS email, min(customer_name) AS customer,
           string_agg(DISTINCT customer_city, ', ' ORDER BY customer_city) AS cities,
           count(DISTINCT customer_city)::int AS city_count,
           count(*)::int AS rows
    FROM staging.flat_sales
    WHERE org_id = $1
    GROUP BY customer_email ORDER BY customer`,

  customerCities: "SELECT name AS customer, email, city FROM public.customers WHERE org_id = $1 ORDER BY name",

  // A list cell ("1850.00, 420.00") can't be multiplied, so the flat table
  // can only total its single-value rows.
  flatRevenue: `
    SELECT count(*)::int AS rows,
           count(*) FILTER (WHERE unit_price LIKE '%,%' OR quantity LIKE '%,%')::int AS list_rows_skipped,
           coalesce(round(sum(unit_price::numeric * quantity::numeric)
             FILTER (WHERE unit_price NOT LIKE '%,%' AND quantity NOT LIKE '%,%'), 2), 0)::float8 AS revenue
    FROM staging.flat_sales
    WHERE org_id = $1`,

  normalizedRevenue: `
    SELECT count(*)::int AS order_lines, coalesce(round(sum(quantity * unit_price), 2), 0)::float8 AS revenue
    FROM public.order_items WHERE org_id = $1`,

  flatProductPrices: `
    SELECT product_name AS product,
           string_agg(DISTINCT unit_price, ', ' ORDER BY unit_price) AS prices_typed,
           count(DISTINCT unit_price)::int AS price_count,
           count(*)::int AS rows
    FROM staging.flat_sales
    WHERE org_id = $1 AND product_name NOT LIKE '%,%'
    GROUP BY product_name ORDER BY product`,

  productPrices: `
    SELECT p.name AS product, p.price::float8 AS current_price,
           array_remove(array_agg(DISTINCT i.unit_price ORDER BY i.unit_price), NULL)::text[] AS sold_at
    FROM public.products p
    LEFT JOIN public.order_items i ON i.org_id = p.org_id AND i.product_id = p.product_id
    WHERE p.org_id = $1
    GROUP BY p.product_id, p.name, p.price ORDER BY product`,

  // --- Company settings (step 07, Phase E; db/migrations/0008) --------------
  // Params: $1 org. No row = the company still uses the defaults.
  settingsGet: `
    SELECT currency, fiscal_year_start_month::int AS fiscal_year_start_month,
           sales_threshold::float8 AS sales_threshold, updated_at::text AS updated_at
    FROM public.company_settings
    WHERE org_id = $1`,

  // Params: $1 org, $2 currency, $3 fiscal_year_start_month, $4 sales_threshold
  // (each NULL = keep the current value), $5 to $7 the defaults, used only when
  // the company has no row yet. One statement, so two admins saving at once
  // can't lose each other's fields.
  settingsUpsert: `
    INSERT INTO public.company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_at)
    SELECT $1, coalesce($2::text, $5::text), coalesce($3::smallint, $6::smallint), coalesce($4::numeric, $7::numeric), now()
    ON CONFLICT (org_id) DO UPDATE SET
      currency                = coalesce($2::text, company_settings.currency),
      fiscal_year_start_month = coalesce($3::smallint, company_settings.fiscal_year_start_month),
      sales_threshold         = coalesce($4::numeric, company_settings.sales_threshold),
      updated_at              = now()
    RETURNING currency, fiscal_year_start_month::int AS fiscal_year_start_month,
              sales_threshold::float8 AS sales_threshold, updated_at::text AS updated_at`,

  // --- Company playbook (step 10, Phase D; db/migrations/0012) ---------------
  // Params: $1 org. No row = the company has no playbook yet (no skill listed).
  playbookGet: `
    SELECT sales_targets, product_terms, signoff_steps, updated_at::text AS updated_at
    FROM public.company_playbooks
    WHERE org_id = $1`,

  // Params: $1 org, $2 sales_targets, $3 product_terms, $4 signoff_steps (each
  // NULL = keep the current value; a new row starts with ''). One statement, so
  // two admins saving at once can't lose each other's fields.
  playbookUpsert: `
    INSERT INTO public.company_playbooks (org_id, sales_targets, product_terms, signoff_steps, updated_at)
    SELECT $1, coalesce($2::text, ''), coalesce($3::text, ''), coalesce($4::text, ''), now()
    ON CONFLICT (org_id) DO UPDATE SET
      sales_targets = coalesce($2::text, company_playbooks.sales_targets),
      product_terms = coalesce($3::text, company_playbooks.product_terms),
      signoff_steps = coalesce($4::text, company_playbooks.signoff_steps),
      updated_at    = now()
    RETURNING sales_targets, product_terms, signoff_steps, updated_at::text AS updated_at`,

  // --- Search by meaning (step 08, Phase D; db/migrations/0009 and 0010) -----
  // Params: $1 org, $2 the question's vector as "[...]", $3 the embedder's
  // model id. Only passages stored with the SAME model are compared (a vector
  // from another model is not comparable). <=> is cosine distance, so
  // similarity = 1 - distance. The three closest; the threshold is applied in
  // src/search.ts. ORDER BY the distance ONLY (Phase H): an extra tie-break
  // column would stop an HNSW index (0011) from supplying the order. Exact
  // ties are therefore returned in no fixed order.
  searchPolicyPassages: `
    SELECT p.document_id, d.title, p.line, p.content,
           1 - (p.embedding <=> $2::vector) AS similarity
    FROM public.policy_passages p
    JOIN public.policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id
    WHERE p.org_id = $1 AND d.org_id = $1 AND d.embedding_model = $3
    ORDER BY p.embedding <=> $2::vector
    LIMIT 3`,

  // Params: $1 org, $2 the description's vector, $3 model id, $4 limit (1..10).
  // ORDER BY the distance only, for the same reason as above.
  findProductsByDescription: `
    SELECT p.name, c.name AS category, p.price::float8 AS price, p.description,
           1 - (p.description_embedding <=> $2::vector) AS similarity
    FROM public.products p
    JOIN public.categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
    WHERE p.org_id = $1 AND c.org_id = $1
      AND p.description_embedding IS NOT NULL
      AND p.description_embedding_model = $3
    ORDER BY p.description_embedding <=> $2::vector
    LIMIT $4`,

  // Step 08, Phase F: search by WORDS, for the eval's comparison with search
  // by meaning (scripts/eval-retrieval.ts). No tool uses it: hybrid search is
  // added only if the measured numbers show it helps.
  // Params: $1 org, $2 text[] patterns ('%word%', with % _ \ escaped), $3 limit.
  productsByNameWords: `
    SELECT p.name
    FROM public.products p
    WHERE p.org_id = $1 AND p.name ILIKE ALL ($2::text[])
    ORDER BY p.name
    LIMIT $3`,

  // --- Replacing a policy document (step 08, Phase E) ----------------------
  // Used by add_policy_document (inside forTenant) AND by the embed script
  // (scripts/embed-company.ts), so both write a document the same way. Run in
  // this order, in ONE transaction: upsert, delete, insert.
  // Params: $1 org, $2 document_id, $3 title, $4 the embedder's model id.
  // A new document starts at version 1; an existing one gets version + 1. The
  // row lock taken here makes a second admin replacing the same document wait.
  upsertPolicyDocument: `
    INSERT INTO public.policy_documents (org_id, document_id, title, embedding_model)
    SELECT $1, $2, $3, $4
    ON CONFLICT (org_id, document_id) DO UPDATE
      SET title = EXCLUDED.title,
          embedding_model = EXCLUDED.embedding_model,
          version = public.policy_documents.version + 1
    RETURNING version`,

  // Step 16 (0018). Params: $1 org, $2 user, $3 tool, $4 outcome, $5 request id.
  // Insert only: the connector has no UPDATE or DELETE on audit_log.
  insertAudit: `
    INSERT INTO public.audit_log (org_id, user_id, tool, outcome, request_id)
    SELECT $1, $2, $3, $4, $5`,

  // Step 16. Params: $1 org, $2 document_id. The current title, so replacing
  // a document can ask the user to confirm it (add_policy_document).
  policyDocumentTitle: `
    SELECT title FROM public.policy_documents WHERE org_id = $1 AND document_id = $2`,

  // Params: $1 org, $2 document_id. The previous version's passages go.
  deletePolicyPassages: `
    DELETE FROM public.policy_passages WHERE org_id = $1 AND document_id = $2`,

  // Params: $1 org, $2 document_id, $3 int[] lines, $4 text[] contents,
  // $5 text[] vectors as "[...]" (cast to vector here).
  insertPolicyPassages: `
    INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding)
    SELECT $1, $2, d.line, d.content, d.embedding::vector
    FROM unnest($3::int[], $4::text[], $5::text[]) AS d (line, content, embedding)
    RETURNING line`,

  // --- year-end sales reports (step 13, 0015) ----------------------------------
  // One run, recorded by start_sales_report before the Workflow starts. A repeat
  // (a retried tool call can't reuse the id, but the Workflow's own "record run"
  // step can replay) inserts nothing. Step 14 (0016): the months it covers too.
  // Params: $1 org, $2 run id, $3 user, $4 year, $5 period start, $6 period end (exclusive).
  reportInsert: `
    INSERT INTO public.sales_reports (org_id, run_id, user_id, year, period_start, period_end)
    SELECT $1, $2::uuid, $3, $4::int, $5::date, $6::date
    ON CONFLICT (run_id) DO NOTHING`,

  // Step 14: how many orders the period holds, counted BEFORE reading, so a
  // large report can state its size when it asks for confirmation.
  // Params: $1 org, $2 from (inclusive), $3 to (exclusive).
  reportCount: `
    SELECT count(*)::int AS orders
    FROM public.orders o
    WHERE o.org_id = $1 AND o.order_date >= $2::date AND o.order_date < $3::date`,

  // Step 14: saves the size and the first progress text. Only an unfinished run changes.
  // Params: $1 org, $2 run id, $3 estimated orders, $4 status message.
  reportEstimate: `
    UPDATE public.sales_reports SET updated_at = now(), estimated_orders = $3::int, status_message = $4
    WHERE org_id = $1 AND run_id = $2::uuid AND stage IN ('reading', 'awaiting_confirmation')`,

  // Step 14: a large report waits for the user's confirmation (task input_required).
  // Params: $1 org, $2 run id, $3 status message.
  reportAwaitConfirm: `
    UPDATE public.sales_reports SET updated_at = now(), stage = 'awaiting_confirmation', status_message = $3
    WHERE org_id = $1 AND run_id = $2::uuid AND stage = 'reading' AND pages_read = 0`,

  // Step 14: the user confirmed it, so it goes back to reading.
  // Params: $1 org, $2 run id, $3 status message.
  reportResume: `
    UPDATE public.sales_reports SET updated_at = now(), stage = 'reading', status_message = $3
    WHERE org_id = $1 AND run_id = $2::uuid AND stage = 'awaiting_confirmation'`,

  // Step 14: the progress text tasks/get shows. Only a run still reading changes.
  // Params: $1 org, $2 run id, $3 status message.
  reportProgress: `
    UPDATE public.sales_reports SET updated_at = now(), status_message = $3
    WHERE org_id = $1 AND run_id = $2::uuid AND stage = 'reading'`,

  // Step 14: cancels a run that has no report yet (the user cancelled or
  // declined, nobody confirmed in time, or the starter lost their membership
  // while it waited). The first reason recorded is kept.
  // Params: $1 org, $2 run id, $3 reason.
  reportCancel: `
    UPDATE public.sales_reports SET updated_at = now(), stage = 'cancelled', refused_reason = $3, status_message = NULL
    WHERE org_id = $1 AND run_id = $2::uuid AND stage IN ('reading', 'awaiting_confirmation')`,

  // One page of a year's sales lines: at most $5 ORDERS after order id $4
  // (keyset, so a replayed page reads exactly the same orders). Revenue is in
  // whole cents, so adding pages up never drifts.
  // Params: $1 org, $2 from (inclusive), $3 to (exclusive), $4 after order id, $5 orders.
  reportPage: `
    SELECT o.order_id::text                               AS order_id,
           to_char(o.order_date, 'YYYY-MM')               AS month,
           p.name                                         AS product,
           c.name                                         AS customer,
           i.quantity::int                                AS units,
           round(i.quantity * i.unit_price * 100)::int    AS cents
    FROM public.orders o
    JOIN public.order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
    JOIN public.products p ON p.org_id = i.org_id AND p.product_id = i.product_id
    JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    WHERE o.org_id = $1
      AND o.order_id IN (
        SELECT po.order_id FROM public.orders po
        WHERE po.org_id = $1 AND po.order_date >= $2::date AND po.order_date < $3::date
          AND po.order_id > $4::bigint
        ORDER BY po.order_id
        LIMIT $5)
    ORDER BY o.order_id, i.product_id`,

  // Progress only grows: a replayed page never moves it back.
  // Params: $1 org, $2 run id, $3 pages read so far.
  reportPagesRead: `
    UPDATE public.sales_reports SET updated_at = now(), pages_read = GREATEST(pages_read, $3::int)
    WHERE org_id = $1 AND run_id = $2::uuid AND stage = 'reading'`,

  // Saves the summary ONCE: only a run still 'reading' changes.
  // Params: $1 org, $2 run id, $3 summary (json text).
  reportSave: `
    UPDATE public.sales_reports SET updated_at = now(), summary = $3::jsonb, stage = 'awaiting_approval'
    WHERE org_id = $1 AND run_id = $2::uuid AND stage = 'reading'`,

  // Ends a run without publishing (refused or expired). Only an unfinished run
  // changes, so the first reason recorded is kept.
  // Params: $1 org, $2 run id, $3 'refused' | 'expired', $4 reason.
  reportEnd: `
    UPDATE public.sales_reports SET updated_at = now(), stage = $3, refused_reason = $4
    WHERE org_id = $1 AND run_id = $2::uuid AND stage IN ('reading', 'awaiting_confirmation', 'awaiting_approval')`,

  // Publishes ONCE: only a run awaiting approval changes.
  // Params: $1 org, $2 run id, $3 approver user id.
  reportPublish: `
    UPDATE public.sales_reports SET updated_at = now(), stage = 'published', approved_by = $3, published_at = now()
    WHERE org_id = $1 AND run_id = $2::uuid AND stage = 'awaiting_approval'`,

  // One of THIS company's runs (another company's id finds nothing: RLS and $1).
  // Params: $1 org, $2 run id.
  reportStatus: `
    SELECT r.run_id::text AS run_id, r.user_id, r.year, r.stage, r.pages_read, r.summary,
           r.approved_by, r.refused_reason,
           to_char(r.period_start, 'YYYY-MM') AS period_from,
           to_char((r.period_end - interval '1 month')::date, 'YYYY-MM') AS period_to,
           r.estimated_orders, r.status_message,
           to_char(r.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at,
           to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
           to_char(r.published_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS published_at
    FROM public.sales_reports r
    WHERE r.org_id = $1 AND r.run_id = $2::uuid`,

  // --- Step 15: the event outbox (0017) and the subscriber directory ------------
  // One event, written in the SAME transaction as the order that caused it.
  // A repeat (same company, name and dedupe key: the order number, or the month
  // for a threshold) inserts nothing and returns no row.
  // Params: $1 org, $2 event id, $3 name, $4 dedupe key, $5 data (json), $6 caused by (user id).
  eventInsert: `
    INSERT INTO public.event_outbox (org_id, event_id, name, dedupe_key, data, caused_by)
    SELECT $1, $2::uuid, $3::text, $4::text, $5::jsonb, $6::text
    ON CONFLICT (org_id, name, dedupe_key) DO NOTHING
    RETURNING event_id::text AS event_id`,

  // A month's sales so far (the threshold check). Runs after the new order's
  // lines are inserted, in the same transaction, so it includes them.
  // Params: $1 org, $2 first day of the month (YYYY-MM-01).
  monthSales: `
    SELECT coalesce(round(sum(${LINE_TOTAL}), 2), 0)::float8 AS total
    FROM public.orders o ${JOIN_ITEMS}
    WHERE o.org_id = $1 AND o.order_date >= $2::date AND o.order_date < ($2::date + interval '1 month')`,

  // Events after a cursor, oldest first (events/poll, and the consumer's view).
  // Params: $1 org, $2 after seq (exclusive), $3 name or null, $4 not older than (timestamptz) or null, $5 limit.
  eventsAfter: `
    SELECT e.seq::text AS seq, e.event_id::text AS event_id, e.name, e.data,
           to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS timestamp
    FROM public.event_outbox e
    WHERE e.org_id = $1 AND e.seq > $2::bigint
      AND ($3::text IS NULL OR e.name = $3::text)
      AND ($4::timestamptz IS NULL OR e.created_at >= $4::timestamptz)
    ORDER BY e.seq
    LIMIT $5`,

  // The newest seq in this company: events/poll's cursor for "from now".
  // Params: $1 org.
  eventsLatestSeq: `
    SELECT coalesce(max(e.seq), 0)::text AS seq
    FROM public.event_outbox e
    WHERE e.org_id = $1`,

  // Recent events, NEWEST first (the list_recent_events fallback).
  // Params: $1 org, $2 before seq (exclusive) or null, $3 name or null, $4 limit.
  eventsRecent: `
    SELECT e.seq::text AS seq, e.event_id::text AS event_id, e.name, e.data,
           to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS timestamp
    FROM public.event_outbox e
    WHERE e.org_id = $1
      AND ($2::bigint IS NULL OR e.seq < $2::bigint)
      AND ($3::text IS NULL OR e.name = $3::text)
    ORDER BY e.seq DESC
    LIMIT $4`,

  // One event of THIS company (the queue consumer). Params: $1 org, $2 event id.
  eventById: `
    SELECT e.seq::text AS seq, e.event_id::text AS event_id, e.name, e.data,
           to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS timestamp,
           e.published_at IS NOT NULL AS published
    FROM public.event_outbox e
    WHERE e.org_id = $1 AND e.event_id = $2::uuid`,

  // Delivered to every webhook subscriber (or given up on). Params: $1 org, $2 event id.
  eventMarkPublished: `
    UPDATE public.event_outbox SET published_at = now()
    WHERE org_id = $1 AND event_id = $2::uuid AND published_at IS NULL`,

  // Committed events whose queue send may have been lost: unpublished after a
  // minute and not re-queued in the last 5 minutes. Marks them re-queued in the
  // same statement, so two callers don't both send them.
  // Params: $1 org, $2 limit.
  eventsRequeue: `
    UPDATE public.event_outbox SET queued_at = now()
    WHERE org_id = $1 AND event_id IN (
      SELECT s.event_id FROM public.event_outbox s
      WHERE s.org_id = $1 AND s.published_at IS NULL
        AND s.created_at < now() - interval '1 minute'
        AND (s.queued_at IS NULL OR s.queued_at < now() - interval '5 minutes')
      ORDER BY s.seq LIMIT $2)
    RETURNING event_id::text AS event_id, caused_by`,

  // Params: $1 org, $2 subscription id, $3 user id, $4 event name.
  subscriberInsert: `
    INSERT INTO public.event_subscribers (org_id, subscription_id, user_id, name)
    SELECT $1, $2::text, $3::text, $4::text
    ON CONFLICT (org_id, subscription_id) DO NOTHING`,

  // Params: $1 org, $2 subscription id, $3 user id (only your own subscription).
  subscriberDelete: `
    DELETE FROM public.event_subscribers
    WHERE org_id = $1 AND subscription_id = $2::text AND user_id = $3::text`,

  // Every subscriber in THIS company for one event name (the consumer's fan-out).
  // Params: $1 org, $2 event name, $3 limit.
  subscribersFor: `
    SELECT s.subscription_id, s.user_id
    FROM public.event_subscribers s
    WHERE s.org_id = $1 AND s.name = $2::text
    ORDER BY s.user_id, s.subscription_id
    LIMIT $3`,

  // A member who has left: all their subscriptions go. Params: $1 org, $2 user id.
  subscriberDeleteUser: `
    DELETE FROM public.event_subscribers
    WHERE org_id = $1 AND user_id = $2::text`,

  // --- Step 20: billing (0019), always in the SHARED database (forBilling) ---

  // The company's plan record; no row means Free. Params: $1 org.
  planRead: `
    SELECT plan, status, stripe_subscription_id, plan_changed_at
    FROM public.company_plans
    WHERE org_id = $1`,

  // A Checkout session the server just created, recorded against THIS company.
  // Params: $1 org, $2 session id, $3 plan, $4 user id (who asked).
  checkoutInsert: `
    INSERT INTO public.checkout_sessions (org_id, session_id, plan, created_by)
    SELECT $1, $2::text, $3::text, $4::text`,

  // The plan a session was opened for: from OUR record, never from Stripe's
  // metadata. Params: $1 org, $2 session id.
  checkoutRead: `
    SELECT plan
    FROM public.checkout_sessions
    WHERE org_id = $1 AND session_id = $2::text`,

  // Applies a plan change unless a NEWER one is already recorded (Stripe can
  // deliver an old event after a new one). Returns a row only when applied.
  // Params: $1 org, $2 plan, $3 status, $4 customer id or null,
  // $5 subscription id or null, $6 the event's time.
  planApply: `
    INSERT INTO public.company_plans (org_id, plan, status, stripe_customer_id, stripe_subscription_id, plan_changed_at, updated_at)
    SELECT $1, $2::text, $3::text, $4::text, $5::text, $6::timestamptz, now()
    ON CONFLICT (org_id) DO UPDATE
      SET plan = EXCLUDED.plan,
          status = EXCLUDED.status,
          stripe_customer_id = COALESCE(EXCLUDED.stripe_customer_id, company_plans.stripe_customer_id),
          stripe_subscription_id = COALESCE(EXCLUDED.stripe_subscription_id, company_plans.stripe_subscription_id),
          plan_changed_at = EXCLUDED.plan_changed_at,
          updated_at = now()
      WHERE company_plans.plan_changed_at <= EXCLUDED.plan_changed_at
    RETURNING plan, plan_changed_at`,

  // Records a Stripe event id; returns a row only the FIRST time (a repeated
  // delivery returns nothing and changes nothing). stripe_events holds no
  // company data, so it has no org_id. Params: $1 event id, $2 event type.
  stripeEventInsert: `
    INSERT INTO public.stripe_events (event_id, type)
    VALUES ($1::text, $2::text)
    ON CONFLICT (event_id) DO NOTHING
    RETURNING event_id`,

  // The webhook's narrow lookups (SECURITY DEFINER, 0019): only a company id.
  // Params: $1 a Checkout session id / a subscription id.
  billingOrgForSession: `SELECT public.billing_org_for_session($1::text) AS org_id`,
  billingOrgForSubscription: `SELECT public.billing_org_for_subscription($1::text) AS org_id`,
} as const;

export type QueryName = keyof typeof QUERIES;
