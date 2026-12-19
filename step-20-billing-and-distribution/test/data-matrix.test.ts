/**
 * Step 06 Phase D: the DATA MATRIX (book lesson 19.12), and the three planted
 * bugs it must catch (or, for bug 3, can't, which the query check covers).
 *
 * Two companies, A and B, each with marker data (names start "MatrixA" /
 * "MatrixB"). Acting as A, for EVERY table with an org_id column (the list
 * comes from the catalog, so a table added later is covered automatically):
 *   - SELECT of B's rows returns nothing          (or: no privilege at all)
 *   - INSERT of a row for B is refused            (WITH CHECK, or no privilege)
 *   - UPDATE / DELETE of B's rows changes nothing (or: no privilege at all)
 *   - CONTROL: A's own rows ARE visible, so the checks above can't pass on an
 *     empty or broken connection
 * Then with NO company set: every table returns nothing (fails closed). And
 * every tool, called with A's token, never shows a B marker but does show A's.
 *
 * The planted bugs are PERMANENT tests. Nothing is planted in a file or an
 * applied migration: bug 1 changes a policy inside a transaction that is
 * always rolled back, bug 2 calls the database the wrong way on purpose, and
 * bug 3 feeds a bad query to the checks. The real code stays bug-free.
 */
import type { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../src/db";
import type { CallContext } from "../src/identity";
import { QUERIES } from "../src/queries";
import { forTenant } from "../src/tenant";
import { callTool, type ToolResult } from "./mcp-client";
import { connectNewUser, type Connection } from "./oauth";
import { CONNECTOR_ROLE, setTenant, withOwnerDb, withOwnerTenant } from "./owner-db";
import { unscopedReferences } from "./query-check";
import { insertKnownCompany } from "./sales-fixtures";

interface TableInfo {
  table: string;
  rls: boolean;
  forced: boolean;
  canSelect: boolean;
}

let A: Connection;
let B: Connection;
let tables: TableInfo[];

beforeAll(async () => {
  A = await connectNewUser("Matrix A");
  B = await connectNewUser("Matrix B");
  await insertKnownCompany(A.orgId, "MatrixA");
  await insertKnownCompany(B.orgId, "MatrixB", 2);
  tables = await withOwnerDb(async (c) =>
    (
      await c.query<TableInfo>(
        `SELECT n.nspname || '.' || t.relname AS table,
                t.relrowsecurity AS rls, t.relforcerowsecurity AS forced,
                has_table_privilege($1, t.oid, 'SELECT') AS "canSelect"
         FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace
         WHERE t.relkind = 'r'
           AND n.nspname IN ('public', 'staging')
           AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'org_id' AND NOT a.attisdropped)
         ORDER BY 1`,
        [CONNECTOR_ROLE],
      )
    ).rows,
  );
}, 60_000);

// ---------------------------------------------------------------------------
// The matrix itself: plain functions, so the planted-bug tests reuse them.
// ---------------------------------------------------------------------------

/** One attempt inside a savepoint, so a refused statement doesn't end the transaction. */
async function attempt(c: Client, sql: string, params: unknown[]): Promise<{ rowCount: number; n?: number; code?: string; message?: string }> {
  await c.query("SAVEPOINT attempt");
  try {
    const r = await c.query<{ n?: number }>(sql, params);
    await c.query("RELEASE SAVEPOINT attempt");
    return { rowCount: r.rowCount ?? 0, n: r.rows[0]?.n };
  } catch (error) {
    await c.query("ROLLBACK TO SAVEPOINT attempt");
    const e = error as { code?: string; message?: string };
    return { rowCount: 0, code: e.code, message: e.message };
  }
}

/** "Refused" means 42501: either row-level security's WITH CHECK, or no privilege at all. */
const refused = (r: { code?: string }) => r.code === "42501";

/**
 * Acting as company `a` (already set on `c`), tries to reach company `b`'s rows
 * in `table`. Returns one line per LEAK found; an empty list means the cell passes.
 * The table name comes from the catalog, never from user input.
 */
async function leaksIn(c: Client, table: string, a: string, b: string): Promise<string[]> {
  const leaks: string[] = [];

  const read = await attempt(c, `SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`, [b]);
  if (!refused(read) && read.n !== 0) leaks.push(`${table}: SELECT saw ${read.n ?? "?"} of B's rows (${read.code ?? "no error"})`);

  // A copy of one of A's own rows, with org_id changed to B. OVERRIDING SYSTEM
  // VALUE keeps the identity values, so the row is complete; only the company differs.
  const write = await attempt(
    c,
    `INSERT INTO ${table} OVERRIDING SYSTEM VALUE
     SELECT (jsonb_populate_record(NULL::${table}, to_jsonb(x) || jsonb_build_object('org_id', $1::text))).*
     FROM ${table} x WHERE x.org_id = $2 LIMIT 1`,
    [b, a],
  );
  if (!refused(write)) {
    // Inserted, or got past row-level security and failed on something else (a key): both are leaks.
    // 0 rows with no error would mean A had nothing to copy: the cell wasn't tested, which is a failure too.
    leaks.push(`${table}: INSERT for B was not refused (${write.code ? `${write.code} ${write.message}` : `${write.rowCount} row(s)`})`);
  }

  for (const sql of [`UPDATE ${table} SET org_id = org_id WHERE org_id = $1`, `DELETE FROM ${table} WHERE org_id = $1`]) {
    const change = await attempt(c, sql, [b]);
    if (!refused(change) && (change.code !== undefined || change.rowCount !== 0)) {
      leaks.push(`${table}: "${sql.split(" ")[0]}" reached B's rows (${change.code ?? `${change.rowCount} row(s)`})`);
    }
  }
  return leaks;
}

/** CONTROL: as company `a` (set on `c`), every readable table shows some of a's rows. Returns the tables that don't. */
async function controlFailures(c: Client, readable: string[], a: string): Promise<string[]> {
  const failures: string[] = [];
  for (const table of readable) {
    const r = await attempt(c, `SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`, [a]);
    if (!r.n) failures.push(`${table}: A sees ${r.n ?? `nothing (${r.code})`} of its own rows`);
  }
  return failures;
}

/** As the CONNECTOR (the Worker's role), in a transaction that is always rolled back; `tenant` null = no company set. */
async function asConnector<T>(tenant: string | null, fn: (c: Client) => Promise<T>): Promise<T> {
  return withDb(async (c) => {
    await c.query("BEGIN");
    try {
      if (tenant !== null) await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
      return await fn(c);
    } finally {
      await c.query("ROLLBACK").catch(() => {});
    }
  });
}

/** A tool-call context for company `orgId`, the shape requireIdentity() reads (the test plays the token check). */
function contextFor(orgId: string): CallContext {
  return {
    http: {
      authInfo: {
        token: "test",
        clientId: "test",
        scopes: [],
        // Step 07: the full tenant context, as resolveTenant() builds it (shared tier).
        extra: { identity: { userId: "matrix", orgId, role: "member", tier: "shared", database: "HYPERDRIVE", requestId: "matrix" } },
      },
    },
  };
}

const readable = () => tables.filter((t) => t.canSelect).map((t) => t.table);

// ---------------------------------------------------------------------------

describe("data matrix: the database (as the connector, acting as company A)", () => {
  it("covers every table with org_id, and each has row-level security ENABLED and FORCED", () => {
    expect(tables.map((t) => t.table)).toEqual([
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
    for (const t of tables) {
      expect(t.rls, `${t.table} relrowsecurity`).toBe(true);
      expect(t.forced, `${t.table} relforcerowsecurity`).toBe(true);
    }
  });

  it("each has ONE policy: for all commands, for every role, USING and WITH CHECK on app.tenant_id", async () => {
    const { rows } = await withOwnerDb((c) =>
      c.query<{ table: string; policyname: string; cmd: string; roles: string; qual: string; with_check: string }>(
        `SELECT schemaname || '.' || tablename AS table, policyname, cmd, roles::text AS roles, qual, with_check
         FROM pg_policies WHERE schemaname IN ('public', 'staging') ORDER BY 1`,
      ),
    );
    expect(rows.map((r) => r.table)).toEqual(tables.map((t) => t.table));
    for (const p of rows) {
      expect({ name: p.policyname, cmd: p.cmd, roles: p.roles }, p.table).toEqual({ name: "tenant_isolation", cmd: "ALL", roles: "{public}" });
      expect(p.qual, `${p.table} USING`).toBe("(org_id = current_setting('app.tenant_id'::text, true))");
      expect(p.with_check, `${p.table} WITH CHECK`).toBe("(org_id = current_setting('app.tenant_id'::text, true))");
    }
  });

  it("every table: B's rows can't be read, written, changed or deleted; and A's own rows ARE visible (control)", async () => {
    const { leaks, control } = await asConnector(A.orgId, async (c) => {
      const leaks: string[] = [];
      for (const t of tables) leaks.push(...(await leaksIn(c, t.table, A.orgId, B.orgId)));
      return { leaks, control: await controlFailures(c, readable(), A.orgId) };
    });
    expect(leaks).toEqual([]);
    expect(control).toEqual([]);
    // The control covers the seventeen tables the tools read (fifteen until step 20, thirteen until step 15, twelve until step 13, ten until step 12, nine until step 10 Phase D, seven until step 08 Phase B).
    expect(readable()).toEqual([
      "public.audit_log", // step 16 (0018)
      "public.categories",
      "public.checkout_sessions", // step 20 (0019)
      "public.company_plans", // step 20 (0019)
      "public.company_playbooks", // step 10, Phase D (0012)
      "public.company_settings",
      "public.customers",
      "public.event_outbox", // step 15 (0017)
      "public.event_subscribers", // step 15 (0017)
      "public.import_row_errors", // step 12 (0014)
      "public.imports", // step 12 (0014)
      "public.order_items",
      "public.orders",
      "public.policy_documents",
      "public.policy_passages",
      "public.products",
      "public.sales_reports", // step 13 (0015)
      "staging.flat_sales",
    ]);
    // 20 tables x 4 checks (18 until step 20, 17 until step 16, 15 until step 15, 13 until step 12, 12 until step 10 Phase D, 10 until step 08 Phase B), each in its own savepoint: many round trips from this
    // machine to Neon (measured: 41 s in one run, over 60 s in a slower one).
  }, 120_000);

  it("fails closed: with NO company set (or an empty one) every table shows nothing", async () => {
    for (const tenant of [null, ""]) {
      const seen = await asConnector(tenant, async (c) => {
        const counts: Record<string, number | string> = {};
        for (const table of readable()) {
          const r = await attempt(c, `SELECT count(*)::int AS n FROM ${table}`, []);
          counts[table] = r.n ?? r.code ?? "?";
        }
        return counts;
      });
      expect(Object.values(seen), `tenant ${JSON.stringify(tenant)}: ${JSON.stringify(seen)}`).toEqual(readable().map(() => 0));
    }
  });
});

describe("data matrix: every tool, called with company A's token", () => {
  it("never shows B's markers, and does show A's (control)", async () => {
    const calls: Array<[string, Record<string, unknown>]> = [
      ["describe_schema", {}],
      ...[
        "monthly_revenue",
        "top_products",
        "best_customers",
        "revenue_by_category",
        "customers_by_city",
        "average_order_value",
        "customers_without_recent_orders",
        "price_history",
      ].map((question): [string, Record<string, unknown>] => ["answer_business_question", { question }]),
      ["answer_business_question", { question: "month_summary", month: "2026-10" }],
      ["answer_business_question", { question: "top_products_in_month", month: "2026-10" }],
      ...["customer_cities", "total_revenue", "product_prices"].map((comparison): [string, Record<string, unknown>] => [
        "compare_designs",
        { comparison },
      ]),
      ["list_orders", { limit: 25 }],
      ["list_orders", { customer: "Matrix" }],
      ["list_orders", { product: "Rice" }],
      ...["month", "product", "customer"].map((by): [string, Record<string, unknown>] => ["get_sales_summary", { by }]),
      ["list_company_members", {}],
      // Step 07, Phase E: the read tools for the company's settings and companies.
      ["get_company_settings", {}],
      ["list_my_companies", {}],
      // Step 08, Phase D: search by meaning. B holds the same sentences with its
      // own marker, so a leak would rank B's twin as high as A's row.
      ["search_sales_policy", { question: "Orders over 10 cartons get 5 percent off." }],
      ["find_products", { description: "long grain rice in a 5 kg bag" }],
    ];
    const results: ToolResult[] = [];
    for (const [tool, args] of calls) {
      const res = await callTool(A.token, tool, args);
      expect(res.result?.isError, `${tool} ${JSON.stringify(args)}: ${JSON.stringify(res.result)}`).not.toBe(true);
      results.push(res.result!);
    }

    // The write tool: B's customer and B's product are refused as unknown; A's own order works.
    const bCustomer = await callTool(A.token, "create_order", {
      customer_email: "matrixb.alpha@shop.example",
      order_date: "2026-11-20",
      lines: [{ product: "MatrixA Rice", quantity: 1 }],
    });
    const bProduct = await callTool(A.token, "create_order", {
      customer_email: "matrixa.alpha@shop.example",
      order_date: "2026-11-20",
      lines: [{ product: "MatrixB Rice", quantity: 1 }],
    });
    expect(bCustomer.result?.isError).toBe(true);
    expect(bProduct.result?.isError).toBe(true);
    const own = await callTool(A.token, "create_order", {
      customer_email: "matrixa.alpha@shop.example",
      order_date: "2026-11-20",
      lines: [{ product: "MatrixA Rice", quantity: 1 }],
    });
    expect(own.result?.isError, JSON.stringify(own.result)).not.toBe(true);
    results.push(own.result!);

    const text = JSON.stringify(results);
    expect(text).toContain("MatrixA"); // control: A's markers are there
    expect(text).not.toMatch(/matrixb/i); // B's never are
    // Errors name only what A typed, never anything of B's beyond it.
    expect(JSON.stringify([bCustomer.result, bProduct.result]).replace(/matrixb\.alpha@shop\.example|MatrixB Rice/g, "")).not.toMatch(/matrixb/i);

    // B's data is untouched: still exactly the 4 fixture orders.
    const bOrders = await withOwnerTenant(B.orgId, async (c) =>
      (await c.query<{ n: number }>("SELECT count(*)::int AS n FROM public.orders WHERE org_id = $1", [B.orgId])).rows[0]!.n,
    );
    expect(bOrders).toBe(4);
    // 26 tool calls, each a new connection plus a forTenant transaction (measured: 98 s).
  }, 240_000);
});

describe("planted bugs (permanent tests; no file or applied migration is changed)", () => {
  it("BUG 1: a policy whose WITH CHECK is true lets A write B's rows, and the matrix catches it", async () => {
    const bCustomerId = await withOwnerTenant(B.orgId, async (c) =>
      (
        await c.query<{ id: string }>("SELECT customer_id::text AS id FROM public.customers WHERE org_id = $1 AND email = $2", [
          B.orgId,
          "matrixb.alpha@shop.example",
        ])
      ).rows[0]!.id,
    );

    const outcome = await withOwnerDb(async (c) => {
      await c.query("BEGIN");
      try {
        // Plant the bug, on the test database only, inside this transaction.
        await c.query("DROP POLICY tenant_isolation ON public.orders");
        await c.query(
          `CREATE POLICY tenant_isolation ON public.orders FOR ALL TO PUBLIC
             USING (org_id = current_setting('app.tenant_id', true))
             WITH CHECK (true)`,
        );
        // Act as the connector in this same transaction. SET ROLE needs the SET
        // option on the membership (PostgreSQL 16+); the owner created the role,
        // so it may grant itself that, and the ROLLBACK takes the grant away again.
        const { rows } = await c.query<{ can_set: boolean }>("SELECT pg_has_role(current_user, $1, 'SET') AS can_set", [CONNECTOR_ROLE]);
        const hadSet = rows[0]!.can_set;
        if (!hadSet) await c.query(`GRANT ${CONNECTOR_ROLE} TO current_user WITH SET TRUE`);
        await c.query(`SET LOCAL ROLE ${CONNECTOR_ROLE}`);
        const who = (await c.query<{ u: string }>("SELECT current_user AS u")).rows[0]!.u;
        await setTenant(c, A.orgId);

        const leaks = await leaksIn(c, "public.orders", A.orgId, B.orgId);
        const direct = await attempt(
          c,
          "INSERT INTO public.orders (org_id, order_number, order_date, customer_id) VALUES ($1, 'LEAK-0001', DATE '2026-11-01', $2::bigint)",
          [B.orgId, bCustomerId],
        );
        return { hadSet, who, leaks, direct };
      } finally {
        await c.query("ROLLBACK");
      }
    });

    console.log(`[report] bug 1: owner had SET on ${CONNECTOR_ROLE} before the test: ${outcome.hadSet}`);
    expect(outcome.who).toBe(CONNECTOR_ROLE);
    // The matrix's INSERT check reports the leak...
    expect(outcome.leaks.some((l) => l.startsWith("public.orders: INSERT for B was not refused"))).toBe(true);
    // ...and it is real: an order for B's customer, written while acting as A, went in.
    expect(outcome.direct).toEqual({ rowCount: 1, n: undefined });

    // After the ROLLBACK the real policy is back, and the same check passes again.
    const after = await asConnector(A.orgId, (c) => leaksIn(c, "public.orders", A.orgId, B.orgId));
    expect(after).toEqual([]);
  }, 60_000);

  it("BUG 2: a query run outside forTenant fails closed, and the matrix CONTROL catches it", async () => {
    // The bug: a tool query sent straight through withDb, with no company set.
    const outside = await withDb(async (c) => (await c.query(QUERIES.revenueByMonth, [A.orgId, null, null])).rows);
    expect(outside).toEqual([]); // fails closed: A sees nothing, not even its own sales

    // The matrix control on such a connection fails for every table: the bug is caught.
    const control = await withDb(async (c) => {
      await c.query("BEGIN");
      try {
        return await controlFailures(c, readable(), A.orgId);
      } finally {
        await c.query("ROLLBACK");
      }
    });
    expect(control).toHaveLength(readable().length);

    // The right way: the same query through forTenant shows A's three months.
    const inside = await forTenant(contextFor(A.orgId), (db) => db.query(QUERIES.revenueByMonth, [A.orgId, null, null]));
    expect(inside.map((r) => r.month)).toEqual(["2026-09", "2026-10", "2026-11"]);
  });

  it("BUG 3: a query with no org_id filter passes the matrix (RLS hides B), so only the query check catches it", async () => {
    const buggy = "SELECT name FROM public.customers ORDER BY name";

    // The matrix's view: run through forTenant as A, no B marker appears, so it PASSES.
    const names = await forTenant(contextFor(A.orgId), (db) => db.query<{ name: string }>(buggy));
    expect(names.length).toBeGreaterThan(0);
    expect(names.every((r) => r.name.startsWith("MatrixA"))).toBe(true);
    expect(JSON.stringify(names)).not.toMatch(/matrixb/i);

    // The query check's view: flagged.
    const businessTables = new Set(tables.map((t) => t.table));
    expect(unscopedReferences(buggy, businessTables)).toEqual(["public.customers has no org_id = $1 filter"]);
  });
});
