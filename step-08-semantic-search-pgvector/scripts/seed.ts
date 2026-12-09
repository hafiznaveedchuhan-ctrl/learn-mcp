import { TENANT_DATABASES, type TenantBinding } from "../src/tenant-databases.ts";
import type { Queryable } from "./migrations.ts";

/**
 * Copies the demo company's sales data into ONE real company, so the person
 * who signs in to that company sees sample data through the tools.
 *
 * This is a developer script, never an MCP tool: the target company is a
 * command-line argument here, while tools only ever take the company from the
 * verified token.
 *
 * Safe to run twice: rows are matched by their natural keys (category and
 * product names, customer email, order number, line number) and inserted with
 * ON CONFLICT DO NOTHING, so a second run adds nothing. Everything happens in
 * one transaction: it all copies, or nothing does.
 *
 * Step 06 Phase D: row-level security is FORCED (migration 0007), so even the
 * owner who runs this script sees only the company set in app.tenant_id. One
 * statement can no longer read demo-company and write yours at once. So, in
 * one transaction:
 *   1. set the company to demo-company and read its rows into memory;
 *   2. set the company to YOURS and insert them, matching by natural key.
 * (If the owner role happens to have BYPASSRLS, this still works the same.)
 */

export const DEMO_ORG_ID = "demo-company";

/** Better Auth ids are letters and digits; allow - and _ too, but nothing that could be odd in SQL or logs. */
const ORG_ID_SHAPE = /^[A-Za-z0-9_-]{8,64}$/;

export interface SeedCounts {
  categories: number;
  products: number;
  /** Step 08: existing products whose missing description was filled from demo-company this run. */
  descriptions: number;
  customers: number;
  orders: number;
  order_items: number;
  flat_sales: number;
}

export function assertSeedTarget(orgId: string): void {
  if (orgId === DEMO_ORG_ID) throw new Error("The target must be YOUR company id, not demo-company.");
  if (!ORG_ID_SHAPE.test(orgId)) {
    throw new Error("That does not look like a company id (8 to 64 letters, digits, - or _). See NOTES.md for how to find yours.");
  }
}

/**
 * Step 07, Phase G: WHERE a company's sample data goes. A company's rows must
 * live in the database its tier routes to, so the seed picks the database
 * from the SAME registry the router, migrate-all and set-tier use
 * (src/tenant-databases.ts). Only the exact words "shared" and "enterprise"
 * are accepted, and there is no default: forgetting the tier can never send
 * an enterprise company's data to the shared database.
 */
export function seedDatabaseFor(tier: string): { binding: TenantBinding; database: string } {
  const matches = (Object.keys(TENANT_DATABASES) as TenantBinding[]).filter((b) => TENANT_DATABASES[b].tier === tier);
  if (matches.length !== 1) {
    throw new Error(`The tier must be "shared" or "enterprise" (as in the company's tenant row in D1), not "${tier}".`);
  }
  const binding = matches[0]!;
  return { binding, database: TENANT_DATABASES[binding].database };
}

/**
 * How many rows `orgId` has in this database (orders + flat_sales), read with
 * the company set, inside a transaction that is always rolled back. The seed
 * script uses it to refuse a company that already has data in ANOTHER tenant
 * database, so one company's data is never split across two.
 */
export async function companyRowCount(client: Queryable, orgId: string): Promise<number> {
  assertSeedTarget(orgId);
  await client.query("BEGIN");
  try {
    await setTenant(client, orgId);
    const { rows } = await client.query<{ n: string }>(
      `SELECT (SELECT count(*) FROM public.orders WHERE org_id = $1)
            + (SELECT count(*) FROM staging.flat_sales WHERE org_id = $1) AS n`,
      [orgId],
    );
    return Number(rows[0]?.n ?? 0);
  } finally {
    await client.query("ROLLBACK");
  }
}

/** Sets the company for the rest of this transaction (row-level security). */
async function setTenant(client: Queryable, orgId: string): Promise<void> {
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
}

/** Copies demo-company's rows into `orgId`. Returns how many rows were INSERTED this run, per table (descriptions: how many were filled in). */
export async function seedCompany(client: Queryable, orgId: string): Promise<SeedCounts> {
  assertSeedTarget(orgId);

  await client.query("BEGIN");
  try {
    // 1. Read the demo company's rows (only demo-company is visible now).
    await setTenant(client, DEMO_ORG_ID);
    const demo = DEMO_ORG_ID;
    const categories = (await client.query<{ name: string }>("SELECT name FROM public.categories WHERE org_id = $1", [demo])).rows;
    const products = (
      await client.query<{ name: string; category: string; price: string; description: string | null }>(
        `SELECT p.name, c.name AS category, p.price::text AS price, p.description
         FROM public.products p
         JOIN public.categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
         WHERE p.org_id = $1`,
        [demo],
      )
    ).rows;
    const customers = (
      await client.query<{ name: string; email: string; city: string }>(
        "SELECT name, email, city FROM public.customers WHERE org_id = $1",
        [demo],
      )
    ).rows;
    const orders = (
      await client.query<{ order_number: string; order_date: string; email: string }>(
        `SELECT o.order_number, to_char(o.order_date, 'YYYY-MM-DD') AS order_date, c.email
         FROM public.orders o
         JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
         WHERE o.org_id = $1
         ORDER BY o.order_date, o.order_number`,
        [demo],
      )
    ).rows;
    const items = (
      await client.query<{ order_number: string; line_no: number; product: string; quantity: number; unit_price: string }>(
        `SELECT o.order_number, i.line_no, p.name AS product, i.quantity, i.unit_price::text AS unit_price
         FROM public.order_items i
         JOIN public.orders o   ON o.org_id = i.org_id AND o.order_id = i.order_id
         JOIN public.products p ON p.org_id = i.org_id AND p.product_id = i.product_id
         WHERE i.org_id = $1`,
        [demo],
      )
    ).rows;
    // The flat spreadsheet keeps its text columns exactly as typed.
    const flat = (
      await client.query<Record<(typeof FLAT_COLUMNS)[number], string | null>>(
        `SELECT ${FLAT_COLUMNS.map((c) => `${c}::text AS ${c}`).join(", ")} FROM staging.flat_sales WHERE org_id = $1 ORDER BY row_id`,
        [demo],
      )
    ).rows;

    // 2. Write them into YOUR company (only your company is visible now).
    //    $1 = your company; the rest are arrays, unnested into rows.
    await setTenant(client, orgId);
    const counts: SeedCounts = {
      categories: await count(
        client,
        `INSERT INTO public.categories (org_id, name)
         SELECT $1, d.name FROM unnest($2::text[]) AS d (name)
         ON CONFLICT (org_id, name) DO NOTHING`,
        [orgId, categories.map((c) => c.name)],
      ),
      // Step 08: the description (migration 0009) is copied too. Its
      // embedding is NOT: each company's vectors are made by the embed script.
      products: await count(
        client,
        `INSERT INTO public.products (org_id, name, category_id, price, description)
         SELECT $1, d.name, tc.category_id, d.price, d.description
         FROM unnest($2::text[], $3::text[], $4::numeric[], $5::text[]) AS d (name, category, price, description)
         JOIN public.categories tc ON tc.org_id = $1 AND tc.name = d.category
         ON CONFLICT (org_id, name) DO NOTHING`,
        [
          orgId,
          products.map((p) => p.name),
          products.map((p) => p.category),
          products.map((p) => p.price),
          products.map((p) => p.description),
        ],
      ),
      // Step 08: a company seeded BEFORE 0009 already has its products, so the
      // INSERT above skips them. Fill only the descriptions that are still
      // missing, matched by name; a product the company renamed or added
      // itself stays without one. Runs after the INSERT (object order).
      descriptions: await count(
        client,
        `UPDATE public.products t
            SET description = d.description
           FROM unnest($2::text[], $3::text[]) AS d (name, description)
          WHERE t.org_id = $1
            AND t.name = d.name
            AND t.description IS NULL
            AND d.description IS NOT NULL`,
        [orgId, products.map((p) => p.name), products.map((p) => p.description)],
      ),
      customers: await count(
        client,
        `INSERT INTO public.customers (org_id, name, email, city)
         SELECT $1, d.name, d.email, d.city FROM unnest($2::text[], $3::text[], $4::text[]) AS d (name, email, city)
         ON CONFLICT (org_id, email) DO NOTHING`,
        [orgId, customers.map((c) => c.name), customers.map((c) => c.email), customers.map((c) => c.city)],
      ),
      orders: await count(
        client,
        `INSERT INTO public.orders (org_id, order_number, order_date, customer_id)
         SELECT $1, d.order_number, d.order_date, tc.customer_id
         FROM unnest($2::text[], $3::date[], $4::text[]) WITH ORDINALITY AS d (order_number, order_date, email, n)
         JOIN public.customers tc ON tc.org_id = $1 AND tc.email = d.email
         ORDER BY d.n
         ON CONFLICT (org_id, order_number) DO NOTHING`,
        [orgId, orders.map((o) => o.order_number), orders.map((o) => o.order_date), orders.map((o) => o.email)],
      ),
      order_items: await count(
        client,
        `INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
         SELECT $1, tor.order_id, d.line_no, tp.product_id, d.quantity, d.unit_price
         FROM unnest($2::text[], $3::int[], $4::text[], $5::int[], $6::numeric[])
                AS d (order_number, line_no, product, quantity, unit_price)
         JOIN public.orders   tor ON tor.org_id = $1 AND tor.order_number = d.order_number
         JOIN public.products tp  ON tp.org_id = $1 AND tp.name = d.product
         ON CONFLICT (org_id, order_id, line_no) DO NOTHING`,
        [
          orgId,
          items.map((i) => i.order_number),
          items.map((i) => i.line_no),
          items.map((i) => i.product),
          items.map((i) => i.quantity),
          items.map((i) => i.unit_price),
        ],
      ),
      // The flat spreadsheet too: compare_designs reads it for YOUR company.
      // It has no natural key, so copy it only if this company has none yet.
      flat_sales: await count(
        client,
        `INSERT INTO staging.flat_sales (org_id, ${FLAT_COLUMNS.join(", ")})
         SELECT $1, ${FLAT_COLUMNS.map((c) => (c === "order_date" ? "d.order_date::date" : `d.${c}`)).join(", ")}
         FROM unnest(${FLAT_COLUMNS.map((_, i) => `$${i + 2}::text[]`).join(", ")}) WITH ORDINALITY
                AS d (${FLAT_COLUMNS.join(", ")}, n)
         WHERE NOT EXISTS (SELECT 1 FROM staging.flat_sales WHERE org_id = $1)
         ORDER BY d.n`,
        [orgId, ...FLAT_COLUMNS.map((column) => flat.map((row) => row[column]))],
      ),
    };
    await client.query("COMMIT");
    return counts;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

/**
 * staging.flat_sales columns copied as they are. All are read as text
 * (order_date is a date column: read as 'YYYY-MM-DD', cast back on insert).
 * Fixed names from this list only; nothing typed by a user goes into the SQL text.
 */
const FLAT_COLUMNS = [
  "order_number",
  "order_date",
  "customer_name",
  "customer_email",
  "customer_city",
  "product_name",
  "category",
  "unit_price",
  "quantity",
] as const;

/** Runs one INSERT ... SELECT (or UPDATE) and returns how many rows it wrote. */
async function count(client: Queryable, insertSql: string, params: unknown[]): Promise<number> {
  const { rows } = await client.query<{ n: string }>(
    `WITH ins AS (${insertSql} RETURNING 1) SELECT count(*) AS n FROM ins`,
    params,
  );
  return Number(rows[0]?.n ?? 0);
}
