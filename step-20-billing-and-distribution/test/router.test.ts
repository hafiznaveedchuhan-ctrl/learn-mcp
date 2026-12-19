/**
 * Step 07 Phase D (README prompt 4): the TENANT ROUTER.
 *
 * - A shared-tier company's queries reach the shared database, and an
 *   enterprise company's reach its OWN database: proven with
 *   current_database(), and end to end through the tools with marker rows.
 * - A tenant row that names a binding not on the list, or one listed for the
 *   other tier, is refused (403): nothing is ever routed by a stored value alone.
 * - Every tenant database gets the same migrations (same files, same checksums),
 *   and the enterprise database has the same forced row-level security.
 * - The helpers migrate-all relies on (databaseUrlFor, the test-database guard).
 *
 * Where it runs: the first block is pure logic; the rest use the local test D1
 * and BOTH Neon test databases (stockroom_test, stockroom_test_enterprise).
 */
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { assertTestDatabase, databaseUrlFor } from "../scripts/migrations.ts";
import type { CallContext } from "../src/identity";
import { TENANT_DATABASES, type TenantBinding } from "../src/tenant-databases";
import { forTenant, routeFor, type TenantContext } from "../src/tenant";
import { callTool } from "./mcp-client";
import { connectNewUser } from "./oauth";
import { CONNECTOR_ROLE, withOwnerDb, withOwnerTenant } from "./owner-db";
import { insertKnownCompany } from "./sales-fixtures";

function ctxFor(orgId: string, tier: TenantContext["tier"], database: TenantBinding | undefined): CallContext {
  const identity = { orgId, userId: "router", role: "member", tier, database, requestId: "router" };
  return { http: { authInfo: { token: "test", clientId: "test", scopes: [], extra: { identity } } } };
}

/** Moves a company to the enterprise tier in the test D1 (what scripts/set-tier.ts prints for an operator). */
async function setTier(orgId: string, tier: string, binding: string): Promise<void> {
  await env.AUTH_DB.prepare("UPDATE tenant SET tier = ?, databaseBinding = ? WHERE organizationId = ?").bind(tier, binding, orgId).run();
}

describe("router rules (pure logic)", () => {
  it("routeFor opens only a listed binding, and only for its own tier", () => {
    expect(routeFor("shared", "HYPERDRIVE")).toBe("HYPERDRIVE");
    expect(routeFor("enterprise", "HYPERDRIVE_ENTERPRISE")).toBe("HYPERDRIVE_ENTERPRISE");
    // Wrong tier for the binding, either way round:
    expect(routeFor("enterprise", "HYPERDRIVE")).toBeUndefined();
    expect(routeFor("shared", "HYPERDRIVE_ENTERPRISE")).toBeUndefined();
    // Not on the list, missing, or an inherited object key:
    for (const stored of ["HYPERDRIVE_EVIL", "AUTH_DB", "", null, "constructor", "__proto__", "toString"]) {
      expect(routeFor("shared", stored), String(stored)).toBeUndefined();
    }
    expect(routeFor(undefined, "HYPERDRIVE")).toBeUndefined();
  });

  it("databaseUrlFor changes only the database name, and refuses odd names", () => {
    const owner = "postgresql://owner:pw@ep-example.region.aws.neon.tech/neondb?sslmode=require";
    const next = new URL(databaseUrlFor(owner, "stockroom_enterprise"));
    expect(next.pathname).toBe("/stockroom_enterprise");
    expect(next.host).toBe("ep-example.region.aws.neon.tech");
    expect(next.username).toBe("owner");
    expect(next.search).toBe("?sslmode=require");
    for (const bad of ["", "Neon", "db;drop", "../x", "a-b"]) expect(() => databaseUrlFor(owner, bad), bad).toThrow(/Invalid/);
  });

  it("the test-database guard allows exactly the two test databases", () => {
    expect(() => assertTestDatabase("stockroom_test")).not.toThrow();
    expect(() => assertTestDatabase("stockroom_test_enterprise")).not.toThrow();
    for (const name of ["neondb", "stockroom_enterprise", "stockroom_test_x", ""]) {
      expect(() => assertTestDatabase(name), name).toThrow(/Refusing/);
    }
  });
});

describe("forTenant routes by the tenant context", () => {
  it("shared reaches stockroom_test; enterprise reaches stockroom_test_enterprise", async () => {
    const where = async (ctx: CallContext) =>
      forTenant(ctx, async (db) => (await db.query<{ name: string }>("SELECT current_database() AS name"))[0]?.name);
    expect(await where(ctxFor("router-shared", "shared", "HYPERDRIVE"))).toBe(TENANT_DATABASES.HYPERDRIVE.testDatabase);
    expect(await where(ctxFor("router-ent", "enterprise", "HYPERDRIVE_ENTERPRISE"))).toBe(
      TENANT_DATABASES.HYPERDRIVE_ENTERPRISE.testDatabase,
    );
  });

  it("a context with no checked database is refused, never sent to the shared one", async () => {
    await expect(forTenant(ctxFor("router-none", "shared", undefined), async () => "ran")).rejects.toThrow(
      /No tenant database/,
    );
  });
});

describe("end to end through the tools: one shared and one enterprise company", () => {
  it("each company sees only its own rows, and the rows live only in its own database", async () => {
    const karachi = await connectNewUser("Karachi Traders Router");
    const lahore = await connectNewUser("Lahore Supplies Router");
    // Set the tier BEFORE the company has data (scripts/set-tier.ts says why).
    await setTier(lahore.orgId, "enterprise", "HYPERDRIVE_ENTERPRISE");

    await insertKnownCompany(karachi.orgId, "KarachiShared");
    await insertKnownCompany(lahore.orgId, "LahoreDedicated", 2, "HYPERDRIVE_ENTERPRISE");

    // Lahore's SAME token (minted before the tier change) now reaches its own database:
    // the tier is read from D1 on every request.
    const lahoreOrders = JSON.stringify(await callTool(lahore.token, "list_orders", { limit: 25 }));
    expect(lahoreOrders).toContain("LahoreDedicated");
    expect(lahoreOrders).not.toContain("KarachiShared");

    const karachiOrders = JSON.stringify(await callTool(karachi.token, "list_orders", { limit: 25 }));
    expect(karachiOrders).toContain("KarachiShared");
    expect(karachiOrders).not.toContain("LahoreDedicated");

    // Where the rows physically are (as the owner, acting for each company).
    const count = (orgId: string, binding: TenantBinding) =>
      withOwnerTenant(
        orgId,
        async (c) => (await c.query<{ n: number }>("SELECT count(*)::int AS n FROM public.orders WHERE org_id = $1", [orgId])).rows[0]!.n,
        binding,
      );
    expect(await count(lahore.orgId, "HYPERDRIVE_ENTERPRISE")).toBe(4);
    expect(await count(lahore.orgId, "HYPERDRIVE")).toBe(0);
    expect(await count(karachi.orgId, "HYPERDRIVE")).toBe(4);
    expect(await count(karachi.orgId, "HYPERDRIVE_ENTERPRISE")).toBe(0);
    // Two sign-ups, two full fixtures and four owner connections (~2.5 s each from
    // this machine to Neon): the 60 s default ran out in step 12's run, so this
    // test gets the same long budget as the other end-to-end tests.
  }, 180_000);

  it("a tenant row naming an unlisted binding, or the other tier's binding, gets 403", async () => {
    const conn = await connectNewUser("Bad Route Co");
    expect((await callTool(conn.token, "list_company_members")).status).toBe(200); // control

    for (const [tier, binding] of [
      ["shared", "HYPERDRIVE_EVIL"],
      ["shared", "HYPERDRIVE_ENTERPRISE"],
      ["enterprise", "HYPERDRIVE"],
    ] as const) {
      await setTier(conn.orgId, tier, binding);
      const res = await callTool(conn.token, "list_orders");
      expect(res.status, `${tier}/${binding}`).toBe(403);
      expect(res.error?.message, `${tier}/${binding}`).toContain("not set up on this server");
    }
  });
});

describe("every tenant database has the same schema", () => {
  it("both test databases recorded the same migration files with the same checksums", async () => {
    const recorded = (binding: TenantBinding) =>
      withOwnerDb(
        async (c) =>
          (await c.query<{ filename: string; checksum: string }>("SELECT filename, checksum FROM public.schema_migrations ORDER BY filename"))
            .rows,
        binding,
      );
    const shared = await recorded("HYPERDRIVE");
    const enterprise = await recorded("HYPERDRIVE_ENTERPRISE");
    expect(shared.length).toBeGreaterThan(0);
    expect(enterprise).toEqual(shared);
  });

  it("the enterprise database forces row-level security on every org_id table, and the connector may connect", async () => {
    const info = await withOwnerDb(async (c) => {
      const tables = (
        await c.query<{ table: string; rls: boolean; forced: boolean }>(
          `SELECT n.nspname || '.' || t.relname AS table, t.relrowsecurity AS rls, t.relforcerowsecurity AS forced
             FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace
            WHERE t.relkind = 'r' AND n.nspname IN ('public', 'staging')
              AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'org_id' AND NOT a.attisdropped)
            ORDER BY 1`,
        )
      ).rows;
      const connect = (
        await c.query<{ ok: boolean }>("SELECT has_database_privilege($1, current_database(), 'CONNECT') AS ok", [CONNECTOR_ROLE])
      ).rows[0]!.ok;
      return { tables, connect };
    }, "HYPERDRIVE_ENTERPRISE");

    expect(info.tables.length).toBe(21); // 19 until step 20 added company_plans and checkout_sessions (0019); 18 until step 16 added audit_log (0018); 16 until step 15 added event_outbox and event_subscribers (0017); 15 until step 13 added sales_reports (0015); 13 until step 12 added imports and import_row_errors (0014); 12 until step 10 Phase D (0012); 10 until step 08 Phase B (0009)
    for (const t of info.tables) expect({ table: t.table, rls: t.rls, forced: t.forced }).toEqual({ table: t.table, rls: true, forced: true });
    expect(info.connect).toBe(true);
  });
});
