/**
 * Step 07, Phase E (README prompt 5): the company's settings and people.
 *
 *   list_my_companies, get_company_settings, update_company_settings (admin),
 *   invite_member (admin, written through Better Auth's adapter),
 *   remove_member (admin, one atomic D1 statement),
 *   and accepting on /accept-invitation through Better Auth's own endpoint
 *   (requireEmailVerificationOnInvitation: true).
 *
 * Every user signs in through the real OAuth flow (test/oauth.ts). Where it
 * runs: the local test D1 and KV, and BOTH Neon test databases. Only test
 * helpers mark a user's email verified (the server sends no email).
 */
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { TenantBinding } from "../src/tenant-databases";
import { callTool, mcpRequest, type RpcResult, type ToolResult } from "./mcp-client";
import { callConfirmed } from "./confirm-helpers";
import { BASE, addMember, connect, connectNewUser, createCompany, fetchWorker, serverAuth, signUpUser, type SignedUpUser } from "./oauth";
import { withOwnerTenant } from "./owner-db";

// ---------------------------------------------------------------------------
// Helpers (test-only)
// ---------------------------------------------------------------------------

/** What an email-verification flow would do. The server itself never sets it. */
async function markVerified(userId: string): Promise<void> {
  await env.AUTH_DB.prepare("UPDATE user SET emailVerified = 1 WHERE id = ?").bind(userId).run();
}

/** A new user whose email is verified. */
async function verifiedUser(name: string): Promise<SignedUpUser> {
  const user = await signUpUser(name);
  await markVerified(user.userId);
  return user;
}

/** Exactly what the /accept-invitation page sends, with the person's own session. */
function acceptAs(user: SignedUpUser, invitationId: string): Promise<Response> {
  return fetchWorker("/api/auth/organization/accept-invitation", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", cookie: user.cookie, origin: BASE },
    body: JSON.stringify({ invitationId }),
  });
}

/** Refused = a JSON-RPC error (for example the input schema) or a tool error result. */
const refused = (res: RpcResult<ToolResult>) => res.error !== undefined || res.result?.isError === true;
const textOf = (res: RpcResult<ToolResult>) => res.result?.content[0]?.text ?? res.error?.message ?? "";

async function invite(token: string, email: string, role: "member" | "admin" = "member"): Promise<string> {
  const res = await callTool(token, "invite_member", { email, role });
  expect(res.result?.isError, textOf(res)).not.toBe(true);
  return String(res.result?.structuredContent?.invitation_id);
}

async function memberRow(orgId: string, userId: string): Promise<{ role: string } | null> {
  return env.AUTH_DB.prepare("SELECT role FROM member WHERE organizationId = ? AND userId = ?").bind(orgId, userId).first<{ role: string }>();
}

async function invitationRow(id: string) {
  return env.AUTH_DB.prepare("SELECT * FROM invitation WHERE id = ?").bind(id).first<Record<string, unknown>>();
}

/** Moves a company to another tier in the test D1 (what scripts/set-tier.ts prints for an operator). */
async function setTier(orgId: string, tier: string, binding: string): Promise<void> {
  await env.AUTH_DB.prepare("UPDATE tenant SET tier = ?, databaseBinding = ? WHERE organizationId = ?").bind(tier, binding, orgId).run();
}

/** How many company_settings rows the company has in one database (as the owner, acting for it). */
function settingsRows(orgId: string, binding: TenantBinding): Promise<number> {
  return withOwnerTenant(
    orgId,
    async (c) => (await c.query<{ n: number }>("SELECT count(*)::int AS n FROM public.company_settings WHERE org_id = $1", [orgId])).rows[0]!.n,
    binding,
  );
}

const settingsOf = (res: RpcResult<ToolResult>) => res.result?.structuredContent as Record<string, unknown> | undefined;

// ---------------------------------------------------------------------------

describe("list_my_companies", () => {
  it("1. lists the user's companies with the current one marked, says 'reconnect', and no tool switches company", async () => {
    const user = await signUpUser("Two Companies");
    const second = await createCompany(user.userId, "Second Co");
    const conn = await connect(user.cookie, second);

    const res = await callTool(conn.token, "list_my_companies");
    expect(res.result?.isError, textOf(res)).not.toBe(true);
    const companies = res.result?.structuredContent?.companies as Array<{ name: string; role: string; current: boolean }>;
    expect(companies).toHaveLength(2);
    expect(companies.filter((c) => c.current).map((c) => c.name)).toEqual(["Second Co"]);
    expect(companies.every((c) => c.role === "admin")).toBe(true);
    expect(textOf(res)).toMatch(/reconnect/i);
    expect(JSON.stringify(res.result)).not.toContain(second); // no company ids reach the model

    const tools = await mcpRequest<{ tools: Array<{ name: string }> }>(conn.token, "tools/list", {});
    expect((tools.result?.tools ?? []).map((t) => t.name).filter((n) => /switch|select|set_active/i.test(n))).toEqual([]);
  });
});

describe("company settings", () => {
  it("2. a fresh company gets the defaults (PKR, July, 0) and they are cached under org:<orgId>:settings", async () => {
    const conn = await connectNewUser("Fresh Settings");
    const res = await callTool(conn.token, "get_company_settings");
    expect(res.result?.isError, textOf(res)).not.toBe(true);
    expect(settingsOf(res)).toEqual({ currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 0, is_default: true, updated_at: null });

    const cached = await env.SETTINGS_CACHE.get(`org:${conn.orgId}:settings`, "json");
    expect(cached).toEqual(settingsOf(res));
    // Every key in the cache starts with a company: none is ever bare.
    const { keys } = await env.SETTINGS_CACHE.list();
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) expect(k.name, k.name).toMatch(/^org:[^:]+:settings$/);
  });

  it("3. each company has its own settings, in its own database (shared and enterprise)", async () => {
    const karachi = await connectNewUser("Karachi Settings");
    const lahore = await connectNewUser("Lahore Settings");
    await setTier(lahore.orgId, "enterprise", "HYPERDRIVE_ENTERPRISE");

    const k = await callTool(karachi.token, "update_company_settings", { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 5000 });
    const l = await callTool(lahore.token, "update_company_settings", { currency: "USD", fiscal_year_start_month: 1, sales_threshold: 250.5 });
    expect(k.result?.isError, textOf(k)).not.toBe(true);
    expect(l.result?.isError, textOf(l)).not.toBe(true);

    const kGet = settingsOf(await callTool(karachi.token, "get_company_settings"));
    const lGet = settingsOf(await callTool(lahore.token, "get_company_settings"));
    expect(kGet).toMatchObject({ currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 5000, is_default: false });
    expect(lGet).toMatchObject({ currency: "USD", fiscal_year_start_month: 1, sales_threshold: 250.5, is_default: false });

    // Where the rows physically are.
    expect(await settingsRows(karachi.orgId, "HYPERDRIVE")).toBe(1);
    expect(await settingsRows(karachi.orgId, "HYPERDRIVE_ENTERPRISE")).toBe(0);
    expect(await settingsRows(lahore.orgId, "HYPERDRIVE_ENTERPRISE")).toBe(1);
    expect(await settingsRows(lahore.orgId, "HYPERDRIVE")).toBe(0);
  });

  it("4. an update clears the cache (only after it is saved); a refused update leaves the cache alone", async () => {
    const conn = await connectNewUser("Cache Clear");
    const key = `org:${conn.orgId}:settings`;

    await callTool(conn.token, "get_company_settings"); // fills the cache
    expect(await env.SETTINGS_CACHE.get(key)).not.toBeNull();

    const bad = await callTool(conn.token, "update_company_settings", { fiscal_year_start_month: 13 });
    expect(refused(bad)).toBe(true);
    expect(await env.SETTINGS_CACHE.get(key)).not.toBeNull(); // untouched

    const good = await callTool(conn.token, "update_company_settings", { sales_threshold: 1234.56 });
    expect(good.result?.isError, textOf(good)).not.toBe(true);
    expect(await env.SETTINGS_CACHE.get(key)).toBeNull(); // cleared after the commit

    const after = settingsOf(await callTool(conn.token, "get_company_settings"));
    // Only the given field changed; the rest kept the defaults it started from.
    expect(after).toMatchObject({ currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 1234.56, is_default: false });
    expect(await env.SETTINGS_CACHE.get(key, "json")).toEqual(after); // refilled from Neon
  });

  it("5. bad input is refused: month 13, a negative threshold, lower-case currency, nothing to change, an extra orgId", async () => {
    const conn = await connectNewUser("Bad Settings");
    for (const args of [
      { fiscal_year_start_month: 13 },
      { fiscal_year_start_month: 0 },
      { sales_threshold: -1 },
      { sales_threshold: 1.234 },
      { currency: "pkr" },
      {},
      { currency: "USD", orgId: conn.orgId },
    ]) {
      const res = await callTool(conn.token, "update_company_settings", args);
      expect(refused(res), JSON.stringify(args)).toBe(true);
    }
    // Nothing was saved.
    expect(await settingsRows(conn.orgId, "HYPERDRIVE")).toBe(0);
  });
});

describe("roles: members can read, only admins change", () => {
  it("6. a member gets 403 on update_company_settings, invite_member and remove_member, but may read", async () => {
    const admin = await signUpUser("Role Admin");
    const company = await createCompany(admin.userId, "Role Co");
    const member = await signUpUser("Role Member");
    await addMember(company, member.userId, "member");
    const memberConn = await connect(member.cookie, company);

    for (const [tool, args] of [
      ["update_company_settings", { currency: "USD" }],
      ["invite_member", { email: "someone@example.com", role: "member" }],
      ["remove_member", { email: admin.email }],
      // Step 08, Phase E: admins only (A3/A8 in add-policy.test.ts check nothing is written).
      ["add_policy_document", { document_id: "shipping", text: "# Shipping\n1. Orders ship on Mondays." }],
    ] as const) {
      // Step 16: a member's token never carries stockroom:admin, so the transport
      // answers HTTP 403 insufficient_scope before the tool runs (test/scopes.test.ts).
      const res = await callTool(memberConn.token, tool, args);
      expect(res.status, tool).toBe(403);
      expect(res.result, tool).toBeUndefined();
    }
    // Nothing happened: no settings row, no invitation, the admin is still there.
    expect(await settingsRows(company, "HYPERDRIVE")).toBe(0);
    const invitations = await env.AUTH_DB.prepare("SELECT count(*) AS n FROM invitation WHERE organizationId = ?").bind(company).first<{ n: number }>();
    expect(invitations?.n).toBe(0);
    expect(await memberRow(company, admin.userId)).not.toBeNull();

    for (const tool of ["get_company_settings", "list_my_companies"]) {
      const res = await callTool(memberConn.token, tool);
      expect(res.result?.isError, `${tool}: ${textOf(res)}`).not.toBe(true);
    }
  });
});

describe("invitations: written through the adapter, accepted through Better Auth's endpoint", () => {
  it("7. the adapter-written row is exactly what the endpoint expects, and a verified, matching invitee joins that company only", async () => {
    const admin = await connectNewUser("Inviting Admin");
    const invitee = await verifiedUser("Invitee Ok");

    const res = await callTool(admin.token, "invite_member", { email: invitee.email.toUpperCase(), role: "admin" });
    expect(res.result?.isError, textOf(res)).not.toBe(true);
    const out = res.result?.structuredContent as { invitation_id: string; accept_url: string; email: string };
    expect(out.email).toBe(invitee.email);
    expect(out.accept_url).toBe(`${BASE}/accept-invitation?id=${encodeURIComponent(out.invitation_id)}`);

    const row = await invitationRow(out.invitation_id);
    expect(row).toMatchObject({
      organizationId: admin.orgId,
      email: invitee.email, // lower case
      role: "admin",
      status: "pending",
      inviterId: admin.userId,
    });
    // Read back through Better Auth's own adapter: the expiry is a real date about 48 h ahead.
    const viaAdapter = await (await serverAuth().$context).adapter.findOne<{ expiresAt: Date }>({
      model: "invitation",
      where: [{ field: "id", value: out.invitation_id }],
    });
    const hours = (new Date(viaAdapter!.expiresAt).getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(47);
    expect(hours).toBeLessThanOrEqual(48);

    const accepted = await acceptAs(invitee, out.invitation_id);
    expect(accepted.status, await accepted.clone().text()).toBe(200);
    expect((await invitationRow(out.invitation_id))?.status).toBe("accepted");
    expect((await memberRow(admin.orgId, invitee.userId))?.role).toBe("admin");

    // The invitee's companies: their own personal one plus the inviter's, nothing else.
    const { results } = await env.AUTH_DB.prepare("SELECT organizationId FROM member WHERE userId = ?").bind(invitee.userId).all<{ organizationId: string }>();
    expect(results).toHaveLength(2);
    expect(results.map((r) => r.organizationId)).toContain(admin.orgId);

    // Reconnect to the new company: /mcp works, with the invited role.
    const inviteeConn = await connect(invitee.cookie, admin.orgId);
    expect(inviteeConn.orgId).toBe(admin.orgId);
    const asAdmin = await callTool(inviteeConn.token, "list_company_members");
    expect(asAdmin.result?.isError, textOf(asAdmin)).not.toBe(true);
  });

  it("8. a verified user whose email does NOT match is refused", async () => {
    const admin = await connectNewUser("Mismatch Admin");
    const invited = await verifiedUser("Invited Person");
    const other = await verifiedUser("Someone Else");
    const id = await invite(admin.token, invited.email);

    const res = await acceptAs(other, id);
    expect(res.ok).toBe(false);
    expect(await memberRow(admin.orgId, other.userId)).toBeNull();
    expect((await invitationRow(id))?.status).toBe("pending");
  });

  it("9. a matching email that is NOT verified is refused", async () => {
    const admin = await connectNewUser("Unverified Admin");
    const invitee = await signUpUser("Unverified Invitee"); // never verified
    const id = await invite(admin.token, invitee.email);

    const res = await acceptAs(invitee, id);
    expect(res.ok).toBe(false);
    expect(await memberRow(admin.orgId, invitee.userId)).toBeNull();
    expect((await invitationRow(id))?.status).toBe("pending");

    // Control: the same person, once verified, can accept the same invitation.
    await markVerified(invitee.userId);
    expect((await acceptAs(invitee, id)).status).toBe(200);
    expect(await memberRow(admin.orgId, invitee.userId)).not.toBeNull();
  });

  it("10. an expired invitation is refused", async () => {
    const admin = await connectNewUser("Expiry Admin");
    const invitee = await verifiedUser("Late Invitee");
    const id = await invite(admin.token, invitee.email);
    // Expire it through Better Auth's own adapter, so the date is stored the way it stores dates.
    await (await serverAuth().$context).adapter.update({
      model: "invitation",
      where: [{ field: "id", value: id }],
      update: { expiresAt: new Date(Date.now() - 60_000) },
    });

    const res = await acceptAs(invitee, id);
    expect(res.ok).toBe(false);
    expect(await memberRow(admin.orgId, invitee.userId)).toBeNull();
  });

  it("11. an invitation works once: a second accept, by the same or another user, is refused", async () => {
    const admin = await connectNewUser("Reuse Admin");
    const invitee = await verifiedUser("Reuse Invitee");
    const other = await verifiedUser("Reuse Other");
    const id = await invite(admin.token, invitee.email);

    expect((await acceptAs(invitee, id)).status).toBe(200);
    expect((await acceptAs(invitee, id)).ok).toBe(false);
    expect((await acceptAs(other, id)).ok).toBe(false);

    const { results } = await env.AUTH_DB.prepare("SELECT userId FROM member WHERE organizationId = ? AND userId IN (?, ?)")
      .bind(admin.orgId, invitee.userId, other.userId)
      .all<{ userId: string }>();
    expect(results.map((r) => r.userId)).toEqual([invitee.userId]);
    expect((await invitationRow(id))?.status).toBe("accepted");
  });

  it("12. accepting adds the member to the invitation's company only; invite_member can't be pointed at another company", async () => {
    const adminA = await connectNewUser("Org A Admin");
    const adminB = await connectNewUser("Org B Admin");
    const invitee = await verifiedUser("Org Invitee");

    // An extra organizationId naming B is refused by the strict schema, and writes nothing for B.
    const pointed = await callTool(adminA.token, "invite_member", { email: invitee.email, role: "member", organizationId: adminB.orgId });
    expect(refused(pointed)).toBe(true);
    const forB = await env.AUTH_DB.prepare("SELECT count(*) AS n FROM invitation WHERE organizationId = ?").bind(adminB.orgId).first<{ n: number }>();
    expect(forB?.n).toBe(0);

    const id = await invite(adminA.token, invitee.email);
    expect((await acceptAs(invitee, id)).status).toBe(200);
    expect(await memberRow(adminA.orgId, invitee.userId)).not.toBeNull();
    expect(await memberRow(adminB.orgId, invitee.userId)).toBeNull();
  });

  it("15. invite_member refuses an existing member and a second pending invitation for the same email", async () => {
    const admin = await signUpUser("Dup Admin");
    const company = await createCompany(admin.userId, "Dup Co");
    const adminConn = await connect(admin.cookie, company);
    const existing = await signUpUser("Already Here");
    await addMember(company, existing.userId, "member");

    const again = await callTool(adminConn.token, "invite_member", { email: existing.email, role: "member" });
    expect(again.result?.isError).toBe(true);
    expect(textOf(again)).toContain("already a member");

    const newcomer = "newcomer@example.com";
    await invite(adminConn.token, newcomer);
    const dup = await callTool(adminConn.token, "invite_member", { email: newcomer, role: "admin" });
    expect(dup.result?.isError).toBe(true);
    expect(textOf(dup)).toContain("already has a pending invitation");
  });
});

describe("remove_member", () => {
  it("13. a removed member's NEXT call is refused (403), and their pending invitations are cancelled", async () => {
    const admin = await signUpUser("Remover");
    const company = await createCompany(admin.userId, "Remove Co");
    const adminConn = await connect(admin.cookie, company);
    const leaver = await signUpUser("Leaver Two");
    // A pending invitation for them, from before they were added directly.
    const pendingId = await invite(adminConn.token, leaver.email);
    await addMember(company, leaver.userId, "member");
    const leaverConn = await connect(leaver.cookie, company);
    expect((await callTool(leaverConn.token, "get_company_settings")).status).toBe(200); // control

    const res = await callConfirmed(adminConn.token, "remove_member", { email: leaver.email });
    expect(res.result?.isError, textOf(res)).not.toBe(true);

    const after = await callTool(leaverConn.token, "get_company_settings"); // the SAME token
    expect(after.status).toBe(403);
    expect(await memberRow(company, leaver.userId)).toBeNull();
    expect((await invitationRow(pendingId))?.status).toBe("canceled");
  });

  it("14. you can't remove yourself; two admins removing each other at once leaves one admin; another company's person is 'not a member'", async () => {
    const first = await signUpUser("Admin One");
    const company = await createCompany(first.userId, "Race Co");
    const second = await signUpUser("Admin Two");
    await addMember(company, second.userId, "admin");
    const firstConn = await connect(first.cookie, company);
    const secondConn = await connect(second.cookie, company);
    const outsider = await signUpUser("Outsider");

    const self = await callConfirmed(firstConn.token, "remove_member", { email: first.email });
    expect(self.result?.isError).toBe(true);
    expect(textOf(self)).toContain("can't remove yourself");

    const notHere = await callConfirmed(firstConn.token, "remove_member", { email: outsider.email });
    expect(textOf(notHere)).toContain("is not a member of your company");
    expect(await memberRow(company, first.userId)).not.toBeNull();

    // A person in ANOTHER company and an email that exists nowhere get the
    // IDENTICAL answer (apart from the email the admin typed), so nobody can
    // learn whether an address is registered elsewhere.
    const nobodyEmail = `nobody-${crypto.randomUUID()}@example.com`;
    const nobody = await callConfirmed(firstConn.token, "remove_member", { email: nobodyEmail });
    const generic = (res: RpcResult<ToolResult>, email: string) => textOf(res).replace(email.toLowerCase(), "<email>");
    expect(nobody.result?.isError).toBe(true);
    expect(notHere.result?.isError).toBe(true);
    expect(generic(nobody, nobodyEmail)).toBe(generic(notHere, outsider.email));

    // The race: each admin removes the other, at the same moment.
    const [a, b] = await Promise.all([
      callConfirmed(firstConn.token, "remove_member", { email: second.email }),
      callConfirmed(secondConn.token, "remove_member", { email: first.email }),
    ]);
    const outcomes = [a, b].map((r) => (r.status === 200 && r.result?.isError !== true ? "removed" : "refused"));
    expect(outcomes.filter((o) => o === "removed"), JSON.stringify([textOf(a), textOf(b)])).toHaveLength(1);

    const admins = await env.AUTH_DB.prepare("SELECT count(*) AS n FROM member WHERE organizationId = ? AND role = 'admin'")
      .bind(company)
      .first<{ n: number }>();
    expect(admins?.n).toBe(1);
  });
});
