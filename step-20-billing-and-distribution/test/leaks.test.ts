/**
 * Step 06 Phase D: what can still leak when the rows are safe (book lesson 19.10).
 *
 *   (a) "not found" is identical for a missing row and another company's row:
 *       test/create-order.test.ts, "create_order tenant isolation" (kept as is).
 *   (b) nothing that skips row-level security is reachable by the connector:
 *       no SECURITY DEFINER function, no view that isn't security_invoker, no
 *       materialized view. Checked in the catalog, with a planted example of
 *       each to prove the check can see one.
 *   (c) TRUNCATE (row-level security doesn't apply to it): test/roles.test.ts.
 *   (d) no row values in logs or tool errors: databaseError() logs only the
 *       SQLSTATE, checked with a REAL Postgres error that carries a marker.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { withDb } from "../src/db";
import { databaseError } from "../src/server";
import { CONNECTOR_ROLE, withOwnerDb } from "./owner-db";
import type { Client } from "pg";

/** Functions, views and materialized views the connector could use to read past row-level security. */
async function bypassesReachableByConnector(c: Client): Promise<{ functions: string[]; views: string[]; matviews: string[] }> {
  const functions = await c.query<{ name: string }>(
    `SELECT n.nspname || '.' || p.proname AS name
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE p.prosecdef
       AND n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND has_schema_privilege($1, n.oid, 'USAGE')
       AND has_function_privilege($1, p.oid, 'EXECUTE')
     ORDER BY 1`,
    [CONNECTOR_ROLE],
  );
  // A view runs with its OWNER's rights unless it is security_invoker, so a view
  // owned by the table owner could skip the policies for whoever reads it.
  const views = await c.query<{ name: string }>(
    `SELECT n.nspname || '.' || v.relname AS name
     FROM pg_class v JOIN pg_namespace n ON n.oid = v.relnamespace
     WHERE v.relkind = 'v'
       AND n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND has_schema_privilege($1, n.oid, 'USAGE')
       AND has_table_privilege($1, v.oid, 'SELECT')
       AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(v.reloptions, '{}')) AS o (opt)
                       WHERE o.opt IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1'))
     ORDER BY 1`,
    [CONNECTOR_ROLE],
  );
  // A materialized view is a stored copy: row-level security never applies to it.
  const matviews = await c.query<{ name: string }>(
    `SELECT n.nspname || '.' || m.relname AS name
     FROM pg_class m JOIN pg_namespace n ON n.oid = m.relnamespace
     WHERE m.relkind = 'm'
       AND has_schema_privilege($1, n.oid, 'USAGE')
       AND has_table_privilege($1, m.oid, 'SELECT')
     ORDER BY 1`,
    [CONNECTOR_ROLE],
  );
  return {
    functions: functions.rows.map((r) => r.name),
    views: views.rows.map((r) => r.name),
    matviews: matviews.rows.map((r) => r.name),
  };
}

/**
 * Step 20: the ONLY two SECURITY DEFINER functions allowed (migration 0019).
 * Stripe's webhook has no signed-in user, so forced row-level security hides
 * which company a Checkout session or subscription belongs to. Each function
 * takes one exact Stripe id and returns one company id (text), never a row, so
 * it can't be used to read business data. Anything else still fails below.
 */
const BILLING_LOOKUPS = ["public.billing_org_for_session", "public.billing_org_for_subscription"];
const withoutLookups = (f: { functions: string[]; views: string[]; matviews: string[] }) => ({
  ...f,
  functions: f.functions.filter((name) => !BILLING_LOOKUPS.includes(name)),
});

describe("(b) nothing that skips row-level security is reachable by the connector", () => {
  it("no SECURITY DEFINER function, no non-invoker view and no materialized view the connector can use", async () => {
    const found = await withOwnerDb(bypassesReachableByConnector);
    expect(withoutLookups(found)).toEqual({ functions: [], views: [], matviews: [] });
    expect(found.functions.filter((name) => BILLING_LOOKUPS.includes(name))).toEqual(BILLING_LOOKUPS);
    // The two allowed ones take ONE text argument and return ONE text value: a company id, never rows.
    const shapes = await withOwnerDb(async (c) =>
      (
        await c.query<{ name: string; args: string; result: string; retset: boolean }>(
          `SELECT n.nspname || '.' || p.proname AS name, pg_get_function_identity_arguments(p.oid) AS args,
                  pg_get_function_result(p.oid) AS result, p.proretset AS retset
             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname || '.' || p.proname = ANY($1::text[]) ORDER BY 1`,
          [BILLING_LOOKUPS],
        )
      ).rows,
    );
    expect(shapes.map((s) => ({ ...s, args: s.args.replace(/^\w+ /, "") }))).toEqual(
      BILLING_LOOKUPS.map((name) => ({ name, args: "text", result: "text", retset: false })),
    );
  });

  it("control: the same check DOES find one of each when planted (inside a rolled-back transaction)", async () => {
    const found = await withOwnerDb(async (c) => {
      await c.query("BEGIN");
      try {
        await c.query(
          "CREATE FUNCTION public.planted_definer() RETURNS bigint LANGUAGE sql SECURITY DEFINER AS 'SELECT count(*) FROM public.orders'",
        );
        await c.query(`GRANT EXECUTE ON FUNCTION public.planted_definer() TO ${CONNECTOR_ROLE}`);
        await c.query("CREATE VIEW public.planted_view AS SELECT org_id, order_number FROM public.orders");
        await c.query("CREATE VIEW public.planted_safe_view WITH (security_invoker = true) AS SELECT org_id FROM public.orders");
        await c.query("CREATE MATERIALIZED VIEW public.planted_matview AS SELECT org_id FROM public.orders WITH NO DATA");
        await c.query(`GRANT SELECT ON public.planted_view, public.planted_safe_view, public.planted_matview TO ${CONNECTOR_ROLE}`);
        return await bypassesReachableByConnector(c);
      } finally {
        await c.query("ROLLBACK");
      }
    });
    // The security_invoker view is NOT reported: it is safe.
    expect(withoutLookups(found)).toEqual({
      functions: ["public.planted_definer"],
      views: ["public.planted_view"],
      matviews: ["public.planted_matview"],
    });
  });
});

describe("(d) no row values in logs or tool errors", () => {
  afterEach(() => vi.restoreAllMocks());

  it("databaseError logs only the tool and the SQLSTATE, never the message that carries the value", async () => {
    const marker = `LEAKMARK-${crypto.randomUUID()}`;
    // A REAL error from Postgres, through the connector: the bad value is
    // quoted inside error.message ('invalid input syntax for type integer: "LEAKMARK-..."').
    const error = await withDb(async (c) => c.query("SELECT $1::int", [marker]).then(() => undefined, (e: unknown) => e));
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(marker); // control: the marker really is in the error
    expect((error as { code?: string }).code).toBe("22P02");

    const logged: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : String(a))).join(" "));
    });
    const result = databaseError("list_orders", error);

    expect(logged).toEqual(["list_orders failed: SQLSTATE 22P02"]);
    expect(JSON.stringify(result)).not.toContain(marker);
    expect(result).toEqual({
      isError: true,
      content: [{ type: "text", text: "list_orders could not read the sales database right now. Try again in a moment." }],
    });
  });

  it("an error with no SQLSTATE is logged as 'unknown', still without its message", () => {
    const logged: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(" ")));
    databaseError("create_order", new Error("Key (email)=(secret@shop.example) already exists"));
    expect(logged).toEqual(["create_order failed: SQLSTATE unknown"]);
  });
});
