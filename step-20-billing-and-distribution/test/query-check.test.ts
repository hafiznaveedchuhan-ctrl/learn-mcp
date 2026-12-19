/**
 * Step 06 Phase D: the QUERY CHECK (test/query-check.ts) over every business
 * statement in src/queries.ts, and a scan of src/ that keeps every database
 * call inside forTenant().
 *
 * Together with the data matrix (test/data-matrix.test.ts) this is how the
 * planted bugs are caught; NOTES.md has the table of which check catches which.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { QUERIES } from "../src/queries";
import { withOwnerDb } from "./owner-db";
import { checkQueries, unscopedReferences } from "./query-check";

/** Every business table: any public or staging table with an org_id column, read from the catalog. */
let businessTables: Set<string>;

beforeAll(async () => {
  businessTables = await withOwnerDb(async (c) => {
    const { rows } = await c.query<{ name: string }>(
      `SELECT table_schema || '.' || table_name AS name
       FROM information_schema.columns
       WHERE column_name = 'org_id' AND table_schema IN ('public', 'staging')`,
    );
    return new Set(rows.map((r) => r.name));
  });
});

describe("query check: every business statement is tied to the company ($1)", () => {
  it("finds the 20 business tables in the catalog", () => {
    expect([...businessTables].sort()).toEqual([
      "public.audit_log", // step 16 (0018)
      "public.categories",
      "public.checkout_sessions", // step 20 (0019)
      "public.company_plans", // step 20 (0019)
      "public.company_playbooks", // step 10, Phase D (0012)
      "public.company_settings", // step 07, Phase E (0008)
      "public.customers",
      "public.event_outbox", // step 15 (0017)
      "public.event_subscribers", // step 15 (0017)
      "public.import_row_errors", // step 12 (0014)
      "public.imports", // step 12 (0014)
      "public.order_items",
      "public.orders",
      "public.policy_documents", // step 08, Phase B (0009)
      "public.policy_passages", // step 08, Phase B (0009)
      "public.products",
      "public.sales_reports", // step 13 (0015)
      "staging.flat_sales",
      "staging.order_lines_2nf",
      "staging.orders_2nf",
      "staging.sales_1nf",
    ]);
  });

  it("every statement in QUERIES passes", () => {
    expect(Object.keys(QUERIES).length).toBeGreaterThanOrEqual(20);
    expect(checkQueries(QUERIES, businessTables)).toEqual({});
  });

  it("PLANTED BUG 3: a tool query with no org_id in its WHERE clause is flagged", () => {
    const planted = { ...QUERIES, customerNames: "SELECT name FROM public.customers ORDER BY name" };
    expect(checkQueries(planted, businessTables)).toEqual({
      customerNames: ["public.customers has no org_id = $1 filter"],
    });
  });

  it("PLANTED BUG (step 08): the policy search joining documents on document_id only is flagged", () => {
    // Joining on org_id to a tied table is enough on its own, so the bug is
    // BOTH: the join drops org_id AND the d.org_id = $1 filter is gone.
    const sql = QUERIES.searchPolicyPassages.replace("d.org_id = p.org_id AND ", "").replace("AND d.org_id = $1 ", "");
    expect(sql).not.toContain("d.org_id"); // the bug really is planted
    expect(checkQueries({ searchPolicyPassages: sql }, businessTables)).toEqual({
      searchPolicyPassages: [
        "public.policy_documents (alias d) is not tied to $1: add d.org_id = $1, or join it on org_id to a table that is",
      ],
    });
  });

  it("also flags a joined table that is never tied to the company", () => {
    const sql = `SELECT o.order_number, c.name
                 FROM public.orders o JOIN public.customers c ON c.customer_id = o.customer_id
                 WHERE o.org_id = $1`;
    expect(unscopedReferences(sql, businessTables)).toEqual([
      "public.customers (alias c) is not tied to $1: add c.org_id = $1, or join it on org_id to a table that is",
    ]);
  });

  it("flags a filter on the wrong parameter, and an INSERT whose company isn't $1", () => {
    expect(unscopedReferences("SELECT * FROM public.orders WHERE org_id = $2", businessTables)).toHaveLength(1);
    expect(unscopedReferences("SELECT * FROM public.orders WHERE org_id = $10", businessTables)).toHaveLength(1);
    expect(
      unscopedReferences("INSERT INTO public.orders (org_id, order_number) SELECT $2, $1", businessTables),
    ).toEqual(['INSERT INTO public.orders must be "(org_id, ...) SELECT $1, ...": the new rows\' company must be $1']);
  });
});

describe("source scan: no database access outside forTenant", () => {
  // Vite reads every src file as text when the test is built.
  const sources = import.meta.glob<string>("../src/*.ts", { query: "?raw", import: "default", eager: true });
  const files = Object.entries(sources).map(([path, text]) => ({ file: path.replace("../src/", ""), text }));

  it("reads the source files", () => {
    expect(files.map((f) => f.file)).toEqual(expect.arrayContaining(["db.ts", "tenant.ts", "sales.ts", "orders.ts", "server.ts"]));
  });

  it('only src/tenant.ts imports "./db", and only src/db.ts imports "pg"', () => {
    const importsDb = files.filter((f) => /from\s+["']\.\/db["']/.test(f.text)).map((f) => f.file);
    const importsPg = files.filter((f) => /from\s+["']pg["']/.test(f.text)).map((f) => f.file);
    expect(importsDb).toEqual(["tenant.ts"]);
    expect(importsPg).toEqual(["db.ts"]);
  });

  it("only src/tenant.ts calls withDb, and it is the only file that sets app.tenant_id", () => {
    expect(files.filter((f) => f.file !== "db.ts" && /\bwithDb\s*\(/.test(f.text)).map((f) => f.file)).toEqual(["tenant.ts"]);
    expect(files.filter((f) => /app\.tenant_id/.test(f.text) && /set_config/.test(f.text)).map((f) => f.file)).toEqual([
      "tenant.ts",
    ]);
  });
});
