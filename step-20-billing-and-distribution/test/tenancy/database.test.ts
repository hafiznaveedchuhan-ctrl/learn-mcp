/**
 * Step 07, Phase F, attempts 4 and 7:
 *   D1 / D2 row-level security with NO WHERE clause, as the CONNECTOR (the
 *           Worker's own role), on BOTH databases, acting as each company
 *   D3      data location from the REAL tenant contexts, checked by THE detector
 *           (probeRouting, the same one the planted-bug meta-test uses)
 *   D4      after real writes through the tools, each company's rows exist
 *           only in its own database, in every org_id table
 */
import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../../src/db";
import { resolveTenant } from "../../src/tenant";
import type { TenantBinding } from "../../src/tenant-databases";
import { callTool } from "../mcp-client";
import { decodeJwt } from "../oauth";
import { CONNECTOR_ROLE, withOwnerDb } from "../owner-db";
import { rowCounts, setupTwoCompanies, type Company, type TwoCompanies } from "./companies";
import { probeRouting } from "./planted-router";

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("Database");
}, 120_000);

/** The org_id tables the connector may read in one database (from its own catalog). */
async function readableOrgTables(binding: TenantBinding): Promise<string[]> {
  return withOwnerDb(
    async (db) =>
      (
        await db.query<{ name: string }>(
          `SELECT n.nspname || '.' || t.relname AS name
             FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace
            WHERE t.relkind = 'r' AND n.nspname IN ('public', 'staging')
              AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'org_id' AND NOT a.attisdropped)
              AND has_table_privilege($1, t.oid, 'SELECT')
            ORDER BY 1`,
          [CONNECTOR_ROLE],
        )
      ).rows.map((r) => r.name),
    binding,
  );
}

/**
 * As the CONNECTOR, in a transaction that is always rolled back, with
 * `tenant` set (or none): which org_ids each table shows to a query that has
 * NO WHERE clause at all. Row-level security alone decides.
 */
async function visibleCompanies(binding: TenantBinding, tenant: string | null, tables: string[]): Promise<Record<string, string[]>> {
  return withDb(async (client: Client) => {
    await client.query("BEGIN");
    try {
      if (tenant !== null) await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
      const seen: Record<string, string[]> = {};
      // Table names come from the catalog, never from input. No WHERE on purpose.
      for (const t of tables) seen[t] = (await client.query<{ org_id: string }>(`SELECT DISTINCT org_id FROM ${t}`)).rows.map((r) => r.org_id);
      return seen;
    } finally {
      await client.query("ROLLBACK").catch(() => {});
    }
  }, binding);
}

const only = (tables: string[], orgIds: string[]) => Object.fromEntries(tables.map((t) => [t, orgIds]));

describe("attempt 4: row-level security, with the WHERE clause removed, as the connector", () => {
  it("D1. shared database (stockroom_test): Karachi sees only Karachi; Lahore and no company see nothing", async () => {
    const tables = await readableOrgTables("HYPERDRIVE");
    expect(tables).toContain("public.company_settings");
    // Step 08, Phase B (0009): the policy tables are covered by the same no-WHERE check.
    expect(tables).toEqual(expect.arrayContaining(["public.policy_documents", "public.policy_passages"]));
    expect(tables).toContain("public.company_playbooks"); // step 10, Phase D (0012)
    expect(tables).toEqual(expect.arrayContaining(["public.imports", "public.import_row_errors"])); // step 12 (0014)
    expect(tables).toContain("public.sales_reports"); // step 13 (0015)
    expect(tables).toEqual(expect.arrayContaining(["public.event_outbox", "public.event_subscribers"])); // step 15 (0017)
    expect(tables).toContain("public.audit_log"); // step 16 (0018)
    expect(tables.length).toBe(18); // 16 until step 20 (0019), 15 until step 16 (0018), 13 until step 15 (0017), 12 until step 13 (0015), 10 until step 12 (0014)
    expect(await visibleCompanies("HYPERDRIVE", c.karachi.orgId, tables)).toEqual(only(tables, [c.karachi.orgId])); // control too
    // Step 20: Lahore is an enterprise company, but its billing row lives in the
    // SHARED database (src/tenant.ts forBilling), so there Lahore sees exactly
    // its own plan row and nothing else: its own, never another company's.
    expect(await visibleCompanies("HYPERDRIVE", c.lahore.orgId, tables)).toEqual({ ...only(tables, []), "public.company_plans": [c.lahore.orgId] });
    expect(await visibleCompanies("HYPERDRIVE", null, tables)).toEqual(only(tables, []));
  }, 120_000);

  it("D2. enterprise database (stockroom_test_enterprise): Lahore sees only Lahore; Karachi and no company see nothing", async () => {
    const tables = await readableOrgTables("HYPERDRIVE_ENTERPRISE");
    expect(tables).toEqual(expect.arrayContaining(["public.policy_documents", "public.policy_passages"]));
    expect(tables).toContain("public.company_playbooks"); // step 10, Phase D (0012)
    expect(tables).toEqual(expect.arrayContaining(["public.imports", "public.import_row_errors"])); // step 12 (0014)
    expect(tables).toContain("public.sales_reports"); // step 13 (0015)
    expect(tables).toEqual(expect.arrayContaining(["public.event_outbox", "public.event_subscribers"])); // step 15 (0017)
    expect(tables).toContain("public.audit_log"); // step 16 (0018)
    expect(tables.length).toBe(18); // 16 until step 20 (0019), 15 until step 16 (0018), 13 until step 15 (0017), 12 until step 13 (0015), 10 until step 12 (0014)
    expect(await visibleCompanies("HYPERDRIVE_ENTERPRISE", c.lahore.orgId, tables)).toEqual(only(tables, [c.lahore.orgId])); // control too
    expect(await visibleCompanies("HYPERDRIVE_ENTERPRISE", c.karachi.orgId, tables)).toEqual(only(tables, []));
    expect(await visibleCompanies("HYPERDRIVE_ENTERPRISE", null, tables)).toEqual(only(tables, []));
  }, 120_000);
});

describe("attempt 7: data location", () => {
  it("D3. the REAL tenant contexts reach each company's own database (THE detector: probeRouting)", async () => {
    const expected: Record<Company["key"], string> = { karachi: "stockroom_test", lahore: "stockroom_test_enterprise" };
    for (const company of [c.karachi, c.lahore]) {
      const result = await resolveTenant(env.AUTH_DB, decodeJwt(company.admin.conn.token), "phase-f-d3");
      expect(result.ok, company.key).toBe(true);
      if (!result.ok) continue;
      const probe = await probeRouting(result.tenant);
      expect(probe.problems, company.key).toEqual([]);
      expect(probe.reached, company.key).toBe(expected[company.key]);
      expect(probe.wroteTo, company.key).toBe(expected[company.key]);
    }
  }, 120_000);

  it("D4. after real writes through the tools, each company's rows exist ONLY in its own database", async () => {
    for (const company of [c.karachi, c.lahore]) {
      const order = await callTool(company.admin.conn.token, "create_order", {
        customer_email: company.customerEmail,
        order_date: "2026-11-25",
        lines: [{ product: company.productName, quantity: 1 }],
      });
      expect(order.result?.isError, JSON.stringify(order.result)).not.toBe(true);
      const settings = await callTool(company.admin.conn.token, "update_company_settings", { currency: "EUR" });
      expect(settings.result?.isError, JSON.stringify(settings.result)).not.toBe(true);
    }

    const nonZero = (counts: Record<string, number>) => Object.entries(counts).filter(([, n]) => n !== 0);
    // Never in the other database, in ANY org_id table.
    expect(nonZero(await rowCounts(c.lahore.orgId, "HYPERDRIVE"))).toEqual([]);
    expect(nonZero(await rowCounts(c.karachi.orgId, "HYPERDRIVE_ENTERPRISE"))).toEqual([]);
    // Control: in its own database, including the new order (4 fixture orders + 1) and its settings row.
    const karachiOwn = await rowCounts(c.karachi.orgId, "HYPERDRIVE");
    const lahoreOwn = await rowCounts(c.lahore.orgId, "HYPERDRIVE_ENTERPRISE");
    for (const own of [karachiOwn, lahoreOwn]) {
      expect(own["public.orders"]).toBe(5);
      expect(own["public.company_settings"]).toBe(1);
    }
  }, 120_000);
});
