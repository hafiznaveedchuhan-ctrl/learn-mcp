/**
 * Step 06, Phase A: two roles, two jobs (db/migrations/0005_connector_role.sql).
 *
 *   owner      runs migrations and seeds (test/owner-db.ts in the tests).
 *   connector  is the ONLY role the Worker uses, through its HYPERDRIVE binding
 *              (src/db.ts). It must never bypass row-level security, change
 *              the schema or TRUNCATE.
 *
 * Checked against the real test database: the catalog (pg_roles, privileges)
 * and real attempts that must be refused.
 */
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db";
import { CONNECTOR_ROLE, withOwnerDb } from "./owner-db";

/** Every business table: any table in public or staging that has an org_id column. */
async function orgTables(): Promise<string[]> {
  return withOwnerDb(async (c) =>
    (
      await c.query<{ name: string }>(
        `SELECT table_schema || '.' || table_name AS name
         FROM information_schema.columns
         WHERE column_name = 'org_id' AND table_schema IN ('public', 'staging')
         ORDER BY 1`,
      )
    ).rows.map((r) => r.name),
  );
}

/** Runs `sql` as the connector inside a transaction that is always rolled back; returns the SQLSTATE it failed with. */
async function connectorErrorCode(sql: string): Promise<string | undefined> {
  return withDb(async (c) => {
    await c.query("BEGIN");
    try {
      await c.query(sql);
      return undefined; // it worked: the caller's expectation will fail
    } catch (error) {
      return (error as { code?: string }).code;
    } finally {
      await c.query("ROLLBACK").catch(() => {});
    }
  });
}

describe("the connector role (stockroom_connector)", () => {
  it("has NO BYPASSRLS, and no superuser, create-role or create-database power", async () => {
    const { rows } = await withOwnerDb((c) =>
      c.query<{ rolbypassrls: boolean; rolsuper: boolean; rolcreaterole: boolean; rolcreatedb: boolean; rolcanlogin: boolean }>(
        "SELECT rolbypassrls, rolsuper, rolcreaterole, rolcreatedb, rolcanlogin FROM pg_roles WHERE rolname = $1",
        [CONNECTOR_ROLE],
      ),
    );
    expect(rows).toHaveLength(1);
    // The check the README asks for: BYPASSRLS would skip every policy (prompt 6).
    expect(rows[0]!.rolbypassrls).toBe(false);
    expect(rows[0]).toEqual({ rolbypassrls: false, rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolcanlogin: true });
  });

  it("is the role the Worker really connects as, through its HYPERDRIVE binding", async () => {
    const who = await withDb(async (c) => (await c.query<{ user: string }>("SELECT current_user AS user")).rows[0]?.user);
    expect(who).toBe(CONNECTOR_ROLE);
  });

  it("can read the tables the tools use, INSERT only orders and order_items (0006), and never UPDATE or DELETE", async () => {
    const { rows } = await withOwnerDb((c) =>
      c.query<{ tbl: string; can_select: boolean; can_insert: boolean; can_change: boolean }>(
        `SELECT t AS tbl,
                has_table_privilege($1, t, 'SELECT') AS can_select,
                has_table_privilege($1, t, 'INSERT') AS can_insert,
                has_table_privilege($1, t, 'UPDATE, DELETE') AS can_change
         FROM unnest($2::text[]) AS t`,
        [
          CONNECTOR_ROLE,
          ["public.categories", "public.products", "public.customers", "public.orders", "public.order_items", "staging.flat_sales"],
        ],
      ),
    );
    expect(rows).toHaveLength(6);
    for (const row of rows) {
      expect(row.can_select, row.tbl).toBe(true);
      expect(row.can_insert, row.tbl).toBe(row.tbl === "public.orders" || row.tbl === "public.order_items");
      expect(row.can_change, row.tbl).toBe(false);
    }
  });

  it("on company_settings (step 07, Phase E): SELECT, INSERT and UPDATE, but never DELETE", async () => {
    const { rows } = await withOwnerDb((c) =>
      c.query<{ can_select: boolean; can_insert: boolean; can_update: boolean; can_delete: boolean }>(
        `SELECT has_table_privilege($1, 'public.company_settings', 'SELECT') AS can_select,
                has_table_privilege($1, 'public.company_settings', 'INSERT') AS can_insert,
                has_table_privilege($1, 'public.company_settings', 'UPDATE') AS can_update,
                has_table_privilege($1, 'public.company_settings', 'DELETE') AS can_delete`,
        [CONNECTOR_ROLE],
      ),
    );
    expect(rows[0]).toEqual({ can_select: true, can_insert: true, can_update: true, can_delete: false });
    // And a real DELETE as the connector is refused, not just "0 rows".
    expect(await connectorErrorCode("DELETE FROM public.company_settings")).toBe("42501");
  });

  it("on the policy tables (step 08, 0009): documents SELECT/INSERT/UPDATE, passages SELECT/INSERT/DELETE; products stays read-only", async () => {
    const { rows } = await withOwnerDb((c) =>
      c.query<{ tbl: string; can_select: boolean; can_insert: boolean; can_update: boolean; can_delete: boolean }>(
        `SELECT t AS tbl,
                has_table_privilege($1, t, 'SELECT') AS can_select,
                has_table_privilege($1, t, 'INSERT') AS can_insert,
                has_table_privilege($1, t, 'UPDATE') AS can_update,
                has_table_privilege($1, t, 'DELETE') AS can_delete
         FROM unnest($2::text[]) AS t ORDER BY 1`,
        [CONNECTOR_ROLE, ["public.policy_documents", "public.policy_passages", "public.products"]],
      ),
    );
    expect(rows).toEqual([
      // An upsert only: no tool removes a document.
      { tbl: "public.policy_documents", can_select: true, can_insert: true, can_update: true, can_delete: false },
      // A replace deletes and re-inserts passages; a passage is never edited in place.
      { tbl: "public.policy_passages", can_select: true, can_insert: true, can_update: false, can_delete: true },
      // Descriptions and embeddings are written by the owner's scripts, never by a tool.
      { tbl: "public.products", can_select: true, can_insert: false, can_update: false, can_delete: false },
    ]);
    // Real attempts are refused, not just "0 rows".
    expect(await connectorErrorCode("DELETE FROM public.policy_documents")).toBe("42501");
    expect(await connectorErrorCode("TRUNCATE public.policy_passages")).toBe("42501");
  });

  it("holds no privilege on any sequence (identity columns don't need one)", async () => {
    const { rows } = await withOwnerDb((c) =>
      c.query<{ seq: string }>(
        `SELECT n.nspname || '.' || s.relname AS seq
         FROM pg_class s JOIN pg_namespace n ON n.oid = s.relnamespace
         WHERE n.nspname IN ('public', 'staging')
           -- CASE fixes the order: Postgres may otherwise call the function on
           -- a non-sequence row before applying relkind = 'S', and fail.
           AND CASE WHEN s.relkind = 'S' THEN has_sequence_privilege($1, s.oid, 'USAGE, SELECT, UPDATE') ELSE false END`,
        [CONNECTOR_ROLE],
      ),
    );
    expect(rows).toEqual([]);
  });

  it("has no privilege at all on the teaching tables or schema_migrations", async () => {
    const { rows } = await withOwnerDb((c) =>
      c.query<{ tbl: string; any_privilege: boolean }>(
        `SELECT t AS tbl, has_table_privilege($1, t, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS any_privilege
         FROM unnest($2::text[]) AS t`,
        [CONNECTOR_ROLE, ["staging.sales_1nf", "staging.orders_2nf", "staging.order_lines_2nf", "public.schema_migrations"]],
      ),
    );
    expect(rows).toHaveLength(4);
    for (const row of rows) expect(row.any_privilege, row.tbl).toBe(false);
  });

  it("can't change the schema: CREATE, ALTER and DROP are refused (42501)", async () => {
    expect(await connectorErrorCode("CREATE TABLE public.connector_was_here (id int)")).toBe("42501");
    expect(await connectorErrorCode("CREATE TABLE staging.connector_was_here (id int)")).toBe("42501");
    expect(await connectorErrorCode("ALTER TABLE public.orders ADD COLUMN sneaky text")).toBe("42501");
    expect(await connectorErrorCode("DROP TABLE public.order_items")).toBe("42501");
  });
});

describe("the owner role (runs migrations and seeds)", () => {
  // REPORTED, not assumed: does Neon give the owner (neondb_owner) BYPASSRLS?
  // FORCE ROW LEVEL SECURITY binds a table's owner only if it has no BYPASSRLS.
  // Either way this test checks that what we see matches what the flag says.
  it("reports whether the owner has BYPASSRLS, and that FORCE behaves accordingly", async () => {
    const { rows } = await withOwnerDb((c) =>
      c.query<{ role: string; rolbypassrls: boolean; rolsuper: boolean }>(
        "SELECT current_user AS role, rolbypassrls, rolsuper FROM pg_roles WHERE rolname = current_user",
      ),
    );
    const owner = rows[0]!;
    console.log(`[report] owner role ${owner.role}: rolbypassrls = ${owner.rolbypassrls}, rolsuper = ${owner.rolsuper}`);

    // With NO company set, how many demo flat_sales rows does the owner see?
    const seen = await withOwnerDb(async (c) => {
      await c.query("BEGIN");
      try {
        const r = await c.query<{ n: number }>("SELECT count(*)::int AS n FROM staging.flat_sales WHERE org_id = 'demo-company'");
        return r.rows[0]!.n;
      } finally {
        await c.query("ROLLBACK");
      }
    });
    console.log(`[report] owner with no company set sees ${seen} demo flat_sales rows`);
    if (owner.rolbypassrls || owner.rolsuper) expect(seen).toBe(196); // the policies don't bind it
    else expect(seen).toBe(0); // FORCE binds the owner: it fails closed like everyone else
  });
});

describe("TRUNCATE (row-level security doesn't apply to it)", () => {
  it("neither the connector nor the owner may TRUNCATE any business table", async () => {
    const tables = await orgTables();
    expect(tables.length).toBeGreaterThanOrEqual(9);
    const { rows } = await withOwnerDb((c) =>
      c.query<{ tbl: string; connector: boolean; owner: boolean }>(
        `SELECT t AS tbl,
                has_table_privilege($1, t, 'TRUNCATE') AS connector,
                has_table_privilege(current_user, t, 'TRUNCATE') AS owner
         FROM unnest($2::text[]) AS t`,
        [CONNECTOR_ROLE, tables],
      ),
    );
    for (const row of rows) {
      expect(row.connector, `connector on ${row.tbl}`).toBe(false);
      expect(row.owner, `owner on ${row.tbl}`).toBe(false);
    }
  });

  it("a real TRUNCATE as the connector is refused", async () => {
    expect(await connectorErrorCode("TRUNCATE public.orders CASCADE")).toBe("42501");
  });
});
