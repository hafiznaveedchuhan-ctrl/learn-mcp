/**
 * Step 05, Phase B: migration 0001 (staging.flat_sales), checked against the
 * real test database that test/global-setup.ts migrated (stockroom_test).
 * Read-only, except the insert-anomaly test, which runs inside a transaction
 * that is always rolled back.
 */
import { describe, expect, it } from "vitest";
// Step 06: these checks read the teaching tables (owner-only), so they use the owner.
// Phase D: row-level security is forced, so the owner acts as the demo company.
import type { Client } from "pg";
import { setTenant, withOwnerDb, withOwnerTenant } from "./owner-db";

const DEMO = "demo-company";

/** The owner, as demo-company (every query here is about the demo data). */
const withDb = <T>(fn: (c: Client) => Promise<T>): Promise<T> => withOwnerTenant(DEMO, fn);
const AYESHA = "ayesha@ayeshastore.example";

describe("migration 0001: staging.flat_sales", () => {
  it("is recorded in public.schema_migrations", async () => {
    const rows = await withDb(async (c) => (await c.query("SELECT filename FROM public.schema_migrations")).rows);
    expect(rows.map((r) => r.filename)).toContain("0001_staging_flat_sales.sql");
  });

  it("every row has a company, and the sample data belongs to the fixed demo company", async () => {
    // (The seed tests copy these rows into test companies too, so other org_ids may exist.
    // Since 0007 the owner sees only demo-company's rows here; no row anywhere may have an
    // empty org_id, which data-matrix.test.ts relies on for "no company set sees nothing".)
    const { rows } = await withDb((c) =>
      c.query<{ demo: string; without_company: string }>(
        `SELECT count(*) FILTER (WHERE org_id = $1)                AS demo,
                count(*) FILTER (WHERE btrim(org_id) = '')         AS without_company
         FROM staging.flat_sales`,
        [DEMO],
      ),
    );
    expect(Number(rows[0]?.demo)).toBe(196);
    expect(rows[0]?.without_company).toBe("0");
  });

  it("covers 12 full past months: December 2025 to November 2026, nothing after 2026-11-30", async () => {
    const { rows } = await withDb((c) =>
      c.query<{ first: string; last: string; future: string }>(
        `SELECT to_char(min(order_date), 'YYYY-MM') AS first,
                to_char(max(order_date), 'YYYY-MM') AS last,
                count(*) FILTER (WHERE order_date > DATE '2026-11-30') AS future
         FROM staging.flat_sales WHERE org_id = $1`,
        [DEMO],
      ),
    );
    expect(rows[0]).toEqual({ first: "2025-12", last: "2026-11", future: "0" });
  });

  it("repeats each customer's details on many rows", async () => {
    const { rows } = await withDb((c) =>
      c.query<{ customer_email: string; n: string }>(
        "SELECT customer_email, count(*) AS n FROM staging.flat_sales WHERE org_id = $1 GROUP BY customer_email",
        [DEMO],
      ),
    );
    const repeated = rows.filter((r) => Number(r.n) > 1);
    expect(repeated.length).toBeGreaterThanOrEqual(8);
  });

  it("update anomaly: Ayesha's one email shows two cities, Lahore and Islamabad", async () => {
    const { rows } = await withDb((c) =>
      c.query<{ customer_city: string }>(
        "SELECT DISTINCT customer_city FROM staging.flat_sales WHERE org_id = $1 AND customer_email = $2 ORDER BY 1",
        [DEMO, AYESHA],
      ),
    );
    expect(rows.map((r) => r.customer_city)).toEqual(["Islamabad", "Lahore"]);
  });

  it("first normal form is broken: at least 3 rows hold several products in one cell", async () => {
    const { rows } = await withDb((c) =>
      c.query<{ n: string }>(
        "SELECT count(*) AS n FROM staging.flat_sales WHERE org_id = $1 AND product_name LIKE '%,%'",
        [DEMO],
      ),
    );
    expect(Number(rows[0]?.n)).toBeGreaterThanOrEqual(3);
  });

  it("insert anomaly: a product with no order can't be stored (NOT NULL on order_number)", async () => {
    await withOwnerDb(async (c) => {
      await c.query("BEGIN");
      try {
        await setTenant(c, DEMO);
        await expect(
          c.query(
            "INSERT INTO staging.flat_sales (org_id, product_name, category, unit_price) VALUES ($1, 'Green Tea 250g', 'Beverages', '780.00')",
            [DEMO],
          ),
        ).rejects.toThrow(/null value in column "order_number"/);
      } finally {
        await c.query("ROLLBACK");
      }
    });
  });

  it("delete anomaly: Saffron and Gwadar Fresh each live on exactly one row", async () => {
    const { rows } = await withDb((c) =>
      c.query<{ saffron: string; gwadar: string }>(
        `SELECT count(*) FILTER (WHERE product_name LIKE '%Saffron%')    AS saffron,
                count(*) FILTER (WHERE customer_name = 'Gwadar Fresh')   AS gwadar
         FROM staging.flat_sales WHERE org_id = $1`,
        [DEMO],
      ),
    );
    expect(rows[0]).toEqual({ saffron: "1", gwadar: "1" });
  });
});
