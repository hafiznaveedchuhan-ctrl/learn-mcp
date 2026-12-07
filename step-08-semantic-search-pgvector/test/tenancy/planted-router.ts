/**
 * Step 07, Phase F: THE planted bug and THE detector (README prompt 7).
 *
 * plantedRouterIgnoresTier: a router that ignores the tier and sends every
 * company to the shared database. It exists ONLY here, in test code: it is
 * passed to resolveTenant's test seam (src/tenant.ts) by the tests, and no
 * production code can reach it (test/tenancy/planted-router.test.ts P3).
 *
 * probeRouting: the ONE detector. test/tenancy/database.test.ts (D3) and
 * planted-router.test.ts (P1, P2) all use it, so the meta-test proves that the
 * very check the suite relies on fires when the bug is planted.
 */
import type { CallContext } from "../../src/identity";
import { QUERIES } from "../../src/queries";
import { forTenant, type TenantContext, type Tier } from "../../src/tenant";
import { TENANT_DATABASES, type TenantBinding } from "../../src/tenant-databases";

/** THE PLANTED BUG: ignore the tier (and the stored binding); everyone goes to the shared database. */
export function plantedRouterIgnoresTier(_tier: Tier | undefined, _storedBinding: string | null): TenantBinding {
  return "HYPERDRIVE";
}

/** The ONE test database the registry lists for a tier: where that tier's rows must live. */
export function expectedTestDatabase(tier: Tier): string {
  const listed = Object.values(TENANT_DATABASES).filter((d) => d.tier === tier);
  if (listed.length !== 1) throw new Error(`expected exactly one tenant database for tier ${tier}, found ${listed.length}`);
  return listed[0]!.testDatabase;
}

/** Wraps a resolved tenant context the way src/index.ts does (authInfo.extra.identity). */
export function callContext(tenant: TenantContext): CallContext {
  return { http: { authInfo: { token: "probe", clientId: "probe", scopes: [], extra: { identity: tenant } } } };
}

/** Thrown at the end of the probe's transaction so forTenant rolls it back. */
class ProbeRollback extends Error {}

export interface ProbeResult {
  /** The database the context's queries reached (current_database()). */
  reached: string;
  /** The database a write made through the context landed in (inside the same transaction). */
  wroteTo: string;
  /** [] = routed correctly. Otherwise, one line per problem. */
  problems: string[];
}

/**
 * Through forTenant, exactly like a tool: read current_database(), WRITE a
 * marker settings row (QUERIES.settingsUpsert) and read it back in the same
 * transaction, then roll everything back. Compares where the context went
 * with where its TIER must go.
 */
export async function probeRouting(tenant: TenantContext): Promise<ProbeResult> {
  let seen: { reached: string; wroteTo: string } | undefined;
  try {
    await forTenant(callContext(tenant), async (db) => {
      const reached = (await db.query<{ name: string }>("SELECT current_database() AS name"))[0]!.name;
      await db.query(QUERIES.settingsUpsert, [db.orgId, "XPR", 1, 1, "PKR", 7, 0]);
      const back = await db.query<{ currency: string }>(QUERIES.settingsGet, [db.orgId]);
      const wroteTo = back[0]?.currency === "XPR" ? reached : "nowhere";
      seen = { reached, wroteTo };
      throw new ProbeRollback(); // forTenant rolls the write back
    });
  } catch (error) {
    if (!(error instanceof ProbeRollback)) throw error;
  }
  if (!seen) throw new Error("probeRouting: the probe did not run");

  const expected = expectedTestDatabase(tenant.tier);
  const problems: string[] = [];
  if (seen.reached !== expected) problems.push(`${tenant.tier} company ${tenant.orgId} reached ${seen.reached}, expected ${expected}`);
  if (seen.wroteTo !== expected) problems.push(`a write for ${tenant.orgId} landed in ${seen.wroteTo}, expected ${expected}`);
  return { ...seen, problems };
}
