/**
 * Step 07, Phase F, attempts 5 and 6:
 *   A1 a token for a company the user is NOT a member of -> 403 (both ways),
 *      and the real company picker refuses to choose it
 *   A2 after remove_member, the removed person's NEXT call -> 403 (both
 *      companies), because membership is re-checked on every request
 */
import { beforeAll, describe, expect, it } from "vitest";
import { callTool } from "../mcp-client";
import { callConfirmed } from "../confirm-helpers";
import { BASE, MCP_URL, decodeJwt, fetchWorker, signWithServerKeys } from "../oauth";
import { setupTwoCompanies, type Company, type TwoCompanies } from "./companies";

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("Authority");
}, 120_000);

describe("attempt 5: a token for a company the user is not a member of", () => {
  it("A1. is refused with 403 both ways, and the picker won't choose that company", async () => {
    for (const [who, other] of [
      [c.karachi, c.lahore],
      [c.lahore, c.karachi],
    ] as Array<[Company, Company]>) {
      const claims = decodeJwt(who.admin.conn.token);
      // Step 16: the real granted scopes, so only the company differs (an "openid"-only token now gets a scope 403 first).
      const base = { sub: who.admin.user.userId, azp: claims.azp, scope: claims.scope, aud: MCP_URL };

      // Control: the same kind of token for their OWN company works.
      const ownToken = await signWithServerKeys({ ...base, org_id: who.orgId });
      expect((await callTool(ownToken, "list_my_companies")).status, `${who.key} own`).toBe(200);

      // Validly signed, right audience, but for the OTHER company: 403, no tool runs.
      const otherToken = await signWithServerKeys({ ...base, org_id: other.orgId });
      for (const tool of ["list_orders", "get_company_settings", "list_my_companies"]) {
        const res = await callTool(otherToken, tool);
        expect(res.status, `${who.key} -> ${other.key} ${tool}`).toBe(403);
        expect(res.result, `${who.key} -> ${other.key} ${tool}`).toBeUndefined();
      }

      // The real picker: setting the other company active with their own session is refused.
      const setActive = await fetchWorker("/api/auth/organization/set-active", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: who.admin.user.cookie, origin: BASE },
        body: JSON.stringify({ organizationId: other.orgId }),
      });
      expect(setActive.ok, `${who.key} set-active ${other.key}: HTTP ${setActive.status}`).toBe(false);
    }
  }, 120_000);
});

describe("attempt 6: the next call after remove_member", () => {
  it.each(["karachi", "lahore"] as const)("A2. %s: the removed member's NEXT call (same token) is 403", async (key) => {
    const company = c[key];
    const leaver = company.member;
    expect((await callTool(leaver.conn.token, "get_company_settings")).status).toBe(200); // control

    const removed = await callConfirmed(company.admin.conn.token, "remove_member", { email: leaver.user.email });
    expect(removed.result?.isError, JSON.stringify(removed.result)).not.toBe(true);

    for (const tool of ["get_company_settings", "list_orders", "list_my_companies"]) {
      const res = await callTool(leaver.conn.token, tool);
      expect(res.status, tool).toBe(403);
      expect(res.result, tool).toBeUndefined();
    }
    // The admin who removed them still works (control).
    expect((await callTool(company.admin.conn.token, "get_company_settings")).status).toBe(200);
  }, 120_000);
});
