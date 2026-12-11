/**
 * Step 07, Phase F, attempt 8: the PLANTED BUG (a permanent test).
 *
 *   P1  the real router: the detector (probeRouting) finds nothing;
 *   P2  META-TEST: with the planted router (ignores the tier) passed to
 *       resolveTenant's test seam, the SAME detector reports the leak; then the
 *       owner proves the planted write left nothing in the shared database;
 *   P3  the seam can't be reached from production code (a source scan).
 */
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { resolveTenant } from "../../src/tenant";
import { decodeJwt } from "../oauth";
import { rowCounts, setupTwoCompanies, type Company, type TwoCompanies } from "./companies";
import { plantedRouterIgnoresTier, probeRouting } from "./planted-router";

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("Planted");
}, 120_000);

async function realContext(company: Company) {
  const result = await resolveTenant(env.AUTH_DB, decodeJwt(company.admin.conn.token), "phase-f-real");
  if (!result.ok) throw new Error(`resolveTenant refused ${company.key}`);
  return result.tenant;
}

describe("planted bug: a router that ignores the tier", () => {
  it("P1. with the REAL router, the detector finds no problem for either company", async () => {
    for (const company of [c.karachi, c.lahore]) {
      const probe = await probeRouting(await realContext(company));
      expect(probe.problems, company.key).toEqual([]);
    }
  });

  it("P2. META-TEST: with the planted router the SAME detector reports the leak, and the planted write left nothing behind", async () => {
    const planted = await resolveTenant(env.AUTH_DB, decodeJwt(c.lahore.admin.conn.token), "phase-f-planted", plantedRouterIgnoresTier);
    expect(planted.ok).toBe(true);
    if (!planted.ok) return;
    // The bug in action: an enterprise company routed to the shared database.
    expect(planted.tenant.tier).toBe("enterprise");
    expect(planted.tenant.database).toBe("HYPERDRIVE");

    const probe = await probeRouting(planted.tenant);
    console.log(`[report] planted router: the detector reported ${JSON.stringify(probe.problems)}`);
    expect(probe.reached).toBe("stockroom_test");
    expect(probe.problems.length).toBeGreaterThan(0);
    expect(probe.problems.join(" ")).toContain("landed in stockroom_test");

    // ROLLBACK PROOF: the owner counts Lahore's orgId in EVERY org_id table of
    // the shared test database, and every count is 0.
    const counts = await rowCounts(c.lahore.orgId, "HYPERDRIVE");
    expect(Object.keys(counts).length).toBeGreaterThanOrEqual(10);
    expect(Object.entries(counts).filter(([, n]) => n !== 0)).toEqual([]);
  });

  it("P3. production can't turn the seam on: src/ calls resolveTenant once, with 3 arguments, and never imports test code", () => {
    // Vite reads every src file as text when the test is built (as in query-check.test.ts).
    const sources = import.meta.glob<string>("../../src/*.ts", { query: "?raw", import: "default", eager: true });
    const files = Object.entries(sources).map(([path, text]) => ({ file: path.replace("../../src/", ""), text }));
    expect(files.map((f) => f.file)).toEqual(expect.arrayContaining(["index.ts", "tenant.ts"]));

    // Every call (not the definition, not a mention in a comment) of resolveTenant in src/.
    const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    const calls = files.flatMap((f) =>
      [...code(f.text).matchAll(/(?<!function\s)\bresolveTenant\s*\(([^)]*)\)/g)].map((m) => ({ file: f.file, args: m[1]! })),
    );
    expect(calls.map((x) => x.file)).toEqual(["index.ts"]);
    const argCount = calls[0]!.args.split(",").filter((a) => a.trim().length > 0).length;
    expect(argCount, calls[0]!.args).toBe(3);

    // No src file imports test code, and the planted router lives only in test/.
    for (const f of files) {
      expect(f.text, f.file).not.toMatch(/from\s+["'][^"']*\btest\//);
      expect(f.text, f.file).not.toContain("plantedRouterIgnoresTier");
    }
  });
});
