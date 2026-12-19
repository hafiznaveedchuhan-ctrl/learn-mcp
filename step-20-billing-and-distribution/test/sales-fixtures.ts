// Step 06: fixtures are inserted by the owner; the Worker's connector role can't write these tables.
// Phase D: row-level security is forced, so the owner sets the company first (setTenant).
import { SHARED_BINDING, type TenantBinding } from "../src/tenant-databases";
import { testEmbed, TEST_EMBEDDER_MODEL } from "../src/test-embedder";
import { withOwnerDb as withDb, setTenant } from "./owner-db";

/**
 * Step 08, Phase D: fixture vectors are REAL test-embedder vectors (the same
 * embedder the tools use in tests), so they rank like real rows. Two companies
 * hold the same sentences, differing only by their marker word: if isolation
 * ever broke, the other company's twin would rank just as high and show up.
 */
const fixtureVector = (text: string) => `[${testEmbed(text).join(",")}]`;

/**
 * A small sales dataset whose answers are worked out BY HAND, inserted for one
 * company in both designs (the normalized tables and staging.flat_sales).
 *
 *   O1 2026-09-10 Alpha Shop : Rice 2 x 100 + Tea 1 x 50  = 250
 *   O2 2026-10-05 Beta Store : Rice 1 x 100               = 100
 *   O3 2026-10-20 Alpha Shop : Tea  3 x 60                = 180
 *   O4 2026-11-15 Gamma Mart : Rice 5 x 100 + Tea 2 x 60  = 620
 *   Total: 200 + 50 + 100 + 180 + 500 + 120 = 1150   (with scale 1)
 *
 * Tea's catalog price is 60 today, but O1 sold it at 50 (price_history).
 * `label` prefixes every customer and product name, so two companies' rows
 * can be told apart; `scale` multiplies every quantity, so their totals differ.
 */
export async function insertKnownCompany(
  orgId: string,
  label = "",
  scale = 1,
  // Step 07: which tenant database the rows go into (the shared one by default).
  binding: TenantBinding = SHARED_BINDING,
): Promise<void> {
  const named = (name: string) => (label ? `${label} ${name}` : name);
  const slug = (label || "known").toLowerCase().replace(/[^a-z0-9]/g, "");
  const customers = [
    { key: "alpha", name: named("Alpha Shop"), email: `${slug}.alpha@shop.example`, city: "Lahore" },
    { key: "beta", name: named("Beta Store"), email: `${slug}.beta@shop.example`, city: "Karachi" },
    { key: "gamma", name: named("Gamma Mart"), email: `${slug}.gamma@shop.example`, city: "Lahore" },
  ];
  // Step 08, Phase D: each product has a description and its embedding.
  const products = [
    { key: "rice", name: named("Rice"), category: "Grocery", price: 100, description: named("Long grain rice in a 5 kg bag.") },
    { key: "tea", name: named("Tea"), category: "Beverages", price: 60, description: named("Loose black tea leaves in a 950 g pack.") },
  ];
  const lines = [
    { order: "K-0001", date: "2026-09-10", customer: "alpha", line: 1, product: "rice", qty: 2, price: 100 },
    { order: "K-0001", date: "2026-09-10", customer: "alpha", line: 2, product: "tea", qty: 1, price: 50 },
    { order: "K-0002", date: "2026-10-05", customer: "beta", line: 1, product: "rice", qty: 1, price: 100 },
    { order: "K-0003", date: "2026-10-20", customer: "alpha", line: 1, product: "tea", qty: 3, price: 60 },
    { order: "K-0004", date: "2026-11-15", customer: "gamma", line: 1, product: "rice", qty: 5, price: 100 },
    { order: "K-0004", date: "2026-11-15", customer: "gamma", line: 2, product: "tea", qty: 2, price: 60 },
  ];

  await withDb(async (c) => {
    await c.query("BEGIN");
    try {
      await setTenant(c, orgId);
      const categoryIds = new Map<string, string>();
      for (const name of ["Grocery", "Beverages"]) {
        const { rows } = await c.query<{ id: string }>(
          "INSERT INTO public.categories (org_id, name) VALUES ($1, $2) RETURNING category_id AS id",
          [orgId, name],
        );
        categoryIds.set(name, rows[0]!.id);
      }
      const productIds = new Map<string, string>();
      for (const p of products) {
        const { rows } = await c.query<{ id: string }>(
          `INSERT INTO public.products (org_id, name, category_id, price, description, description_embedding, description_embedding_model)
           VALUES ($1, $2, $3, $4, $5, $6::vector, $7) RETURNING product_id AS id`,
          [orgId, p.name, categoryIds.get(p.category), p.price, p.description, fixtureVector(p.description), TEST_EMBEDDER_MODEL],
        );
        productIds.set(p.key, rows[0]!.id);
      }
      const customerIds = new Map<string, string>();
      for (const cu of customers) {
        const { rows } = await c.query<{ id: string }>(
          "INSERT INTO public.customers (org_id, name, email, city) VALUES ($1, $2, $3, $4) RETURNING customer_id AS id",
          [orgId, cu.name, cu.email, cu.city],
        );
        customerIds.set(cu.key, rows[0]!.id);
      }
      const orderIds = new Map<string, string>();
      for (const l of lines) {
        if (!orderIds.has(l.order)) {
          const { rows } = await c.query<{ id: string }>(
            "INSERT INTO public.orders (org_id, order_number, order_date, customer_id) VALUES ($1, $2, $3, $4) RETURNING order_id AS id",
            [orgId, l.order, l.date, customerIds.get(l.customer)],
          );
          orderIds.set(l.order, rows[0]!.id);
        }
        await c.query(
          "INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5, $6)",
          [orgId, orderIds.get(l.order), l.line, productIds.get(l.product), l.qty * scale, l.price],
        );
        const cu = customers.find((x) => x.key === l.customer)!;
        const p = products.find((x) => x.key === l.product)!;
        await c.query(
          `INSERT INTO staging.flat_sales (org_id, order_number, order_date, customer_name, customer_email, customer_city,
             product_name, category, unit_price, quantity)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [orgId, l.order, l.date, cu.name, cu.email, cu.city, p.name, p.category, l.price.toFixed(2), String(l.qty * scale)],
        );
      }
      // Step 07, Phase E: a saved settings row (not the defaults), so the data
      // matrix's CONTROL also sees the company's own row in company_settings.
      await c.query(
        `INSERT INTO public.company_settings (org_id, currency, fiscal_year_start_month, sales_threshold)
         VALUES ($1, 'USD', 1, $2) ON CONFLICT (org_id) DO NOTHING`,
        [orgId, 100 * scale],
      );
      // Step 10, Phase D (0012): a saved playbook row with the marker label, so
      // the data matrix CONTROL (and its INSERT copy) also covers company_playbooks.
      await c.query(
        `INSERT INTO public.company_playbooks (org_id, sales_targets, product_terms, signoff_steps)
         VALUES ($1, $2, '', '') ON CONFLICT (org_id) DO NOTHING`,
        [orgId, named("Playbook targets")],
      );
      // Step 12 (0014): one finished import with one failed row, so the data
      // matrix CONTROL (and its INSERT copy) also covers imports and
      // import_row_errors. Added once per company (a repeat run adds nothing).
      await c.query(
        `INSERT INTO public.imports (org_id, import_id, user_id, total_rows)
         SELECT $1, gen_random_uuid(), 'fixture', 1
         WHERE NOT EXISTS (SELECT 1 FROM public.imports WHERE org_id = $1)`,
        [orgId],
      );
      await c.query(
        `INSERT INTO public.import_row_errors (org_id, import_id, row_no, reason)
         SELECT org_id, import_id, 1, $2 FROM public.imports WHERE org_id = $1 ORDER BY created_at LIMIT 1
         ON CONFLICT DO NOTHING`,
        [orgId, named("Import row error")],
      );
      // Step 13 (0015): one published report per company, so the data matrix
      // CONTROL (and its INSERT copy) also covers sales_reports.
      await c.query(
        `INSERT INTO public.sales_reports (org_id, run_id, user_id, year, period_start, period_end, stage, summary)
         SELECT $1, gen_random_uuid(), 'fixture', 2026, '2026-01-01', '2027-01-01', 'published', jsonb_build_object('note', $2::text)
         WHERE NOT EXISTS (SELECT 1 FROM public.sales_reports WHERE org_id = $1)`,
        [orgId, named("Fixture report")],
      );
      // Step 15 (0017): one past event (already published, so neither the
      // consumer nor requeueStale touches it) and one subscriber row per
      // company, so the data matrix CONTROL (and its INSERT copy) also covers
      // event_outbox and event_subscribers.
      await c.query(
        `INSERT INTO public.event_outbox (org_id, event_id, name, dedupe_key, data, caused_by, created_at, published_at)
         SELECT $1, gen_random_uuid(), 'order.created', 'FIX-0001',
                jsonb_build_object('order_number', 'FIX-0001', 'order_date', '2026-01-05', 'total', 100,
                                   'currency', 'PKR', 'customer', '«' || $2::text || '»'),
                'fixture', now() - interval '1 day', now() - interval '1 day'
         WHERE NOT EXISTS (SELECT 1 FROM public.event_outbox WHERE org_id = $1)`,
        [orgId, named("Fixture Shop")],
      );
      await c.query(
        `INSERT INTO public.event_subscribers (org_id, subscription_id, user_id, name)
         SELECT $1, 'sub_fixture', 'fixture', 'sales.threshold_reached'
         ON CONFLICT DO NOTHING`,
        [orgId],
      );
      // Step 16 (0018): one audit row per company, so the data matrix CONTROL
      // also covers audit_log.
      await c.query(
        `INSERT INTO public.audit_log (org_id, user_id, tool, outcome, request_id)
         SELECT $1, 'fixture', 'create_order', 'ok', 'fixture'
         WHERE NOT EXISTS (SELECT 1 FROM public.audit_log WHERE org_id = $1)`,
        [orgId],
      );
      // Step 20 (0019): a plan row and one recorded checkout per company, so
      // the data matrix CONTROL also covers company_plans and checkout_sessions.
      await c.query(
        `INSERT INTO public.company_plans (org_id, plan, status, plan_changed_at)
         SELECT $1, 'business', 'active', 'epoch'
         ON CONFLICT (org_id) DO NOTHING`,
        [orgId],
      );
      await c.query(
        `INSERT INTO public.checkout_sessions (org_id, session_id, plan, created_by)
         SELECT $1, 'cs_fixture_' || md5($1), 'team', 'fixture'
         ON CONFLICT DO NOTHING`,
        [orgId],
      );
      // Step 08, Phase B: one policy document with two passages (marker text),
      // so the data matrix's CONTROL and the no-WHERE checks also see the
      // company's own rows in policy_documents and policy_passages.
      // Phase C (0010): the document records the model of its vectors.
      // Phase D: the vectors are real test-embedder vectors (fixtureVector).
      await c.query(
        "INSERT INTO public.policy_documents (org_id, document_id, title, embedding_model) VALUES ($1, 'discounts', $2, $3) ON CONFLICT DO NOTHING",
        [orgId, named("Discount policy"), TEST_EMBEDDER_MODEL],
      );
      for (const [line, content] of [
        [1, named("Orders over 10 cartons get 5 percent off.")],
        [2, named("Discounts never stack with a promotion.")],
      ] as const) {
        await c.query(
          "INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, 'discounts', $2, $3, $4::vector) ON CONFLICT DO NOTHING",
          [orgId, line, content, fixtureVector(content)],
        );
      }
      await c.query("COMMIT");
    } catch (error) {
      await c.query("ROLLBACK");
      throw error;
    }
  }, binding);
}
