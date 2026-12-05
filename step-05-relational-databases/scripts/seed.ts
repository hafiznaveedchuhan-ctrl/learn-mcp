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
 */

export const DEMO_ORG_ID = "demo-company";

/** Better Auth ids are letters and digits; allow - and _ too, but nothing that could be odd in SQL or logs. */
const ORG_ID_SHAPE = /^[A-Za-z0-9_-]{8,64}$/;

export interface SeedCounts {
  categories: number;
  products: number;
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

/** Copies demo-company's rows into `orgId`. Returns how many rows were INSERTED this run, per table. */
export async function seedCompany(client: Queryable, orgId: string): Promise<SeedCounts> {
  assertSeedTarget(orgId);
  // $1 = where to copy FROM (the demo company), $2 = where to copy TO (yours).
  const params = [DEMO_ORG_ID, orgId];

  await client.query("BEGIN");
  try {
    const counts: SeedCounts = {
      categories: await count(
        client,
        `INSERT INTO public.categories (org_id, name)
         SELECT $2, name FROM public.categories WHERE org_id = $1
         ON CONFLICT (org_id, name) DO NOTHING`,
        params,
      ),
      products: await count(
        client,
        `INSERT INTO public.products (org_id, name, category_id, price)
         SELECT $2, p.name, tc.category_id, p.price
         FROM public.products p
         JOIN public.categories dc ON dc.org_id = p.org_id AND dc.category_id = p.category_id
         JOIN public.categories tc ON tc.org_id = $2 AND tc.name = dc.name
         WHERE p.org_id = $1
         ON CONFLICT (org_id, name) DO NOTHING`,
        params,
      ),
      customers: await count(
        client,
        `INSERT INTO public.customers (org_id, name, email, city)
         SELECT $2, name, email, city FROM public.customers WHERE org_id = $1
         ON CONFLICT (org_id, email) DO NOTHING`,
        params,
      ),
      orders: await count(
        client,
        `INSERT INTO public.orders (org_id, order_number, order_date, customer_id)
         SELECT $2, o.order_number, o.order_date, tc.customer_id
         FROM public.orders o
         JOIN public.customers dc ON dc.org_id = o.org_id AND dc.customer_id = o.customer_id
         JOIN public.customers tc ON tc.org_id = $2 AND tc.email = dc.email
         WHERE o.org_id = $1
         ORDER BY o.order_date, o.order_number
         ON CONFLICT (org_id, order_number) DO NOTHING`,
        params,
      ),
      order_items: await count(
        client,
        `INSERT INTO public.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
         SELECT $2, tor.order_id, i.line_no, tp.product_id, i.quantity, i.unit_price
         FROM public.order_items i
         JOIN public.orders   dor ON dor.org_id = i.org_id AND dor.order_id = i.order_id
         JOIN public.orders   tor ON tor.org_id = $2 AND tor.order_number = dor.order_number
         JOIN public.products dp  ON dp.org_id = i.org_id AND dp.product_id = i.product_id
         JOIN public.products tp  ON tp.org_id = $2 AND tp.name = dp.name
         WHERE i.org_id = $1
         ON CONFLICT (org_id, order_id, line_no) DO NOTHING`,
        params,
      ),
      // The flat spreadsheet too: compare_designs reads it for YOUR company.
      // It has no natural key, so copy it only if this company has none yet.
      flat_sales: await count(
        client,
        `INSERT INTO staging.flat_sales
           (org_id, order_number, order_date, customer_name, customer_email, customer_city,
            product_name, category, unit_price, quantity)
         SELECT $2, order_number, order_date, customer_name, customer_email, customer_city,
                product_name, category, unit_price, quantity
         FROM staging.flat_sales
         WHERE org_id = $1
           AND NOT EXISTS (SELECT 1 FROM staging.flat_sales WHERE org_id = $2)
         ORDER BY row_id`,
        params,
      ),
    };
    await client.query("COMMIT");
    return counts;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

/** Runs one INSERT ... SELECT and returns how many rows it inserted. */
async function count(client: Queryable, insertSql: string, params: unknown[]): Promise<number> {
  const { rows } = await client.query<{ n: string }>(
    `WITH ins AS (${insertSql} RETURNING 1) SELECT count(*) AS n FROM ins`,
    params,
  );
  return Number(rows[0]?.n ?? 0);
}
