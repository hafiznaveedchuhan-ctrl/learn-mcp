/**
 * Step 16 (README prompt 4, SECURITY.md R3 and R4): destructive and
 * irreversible tools need the PERSON's confirmation, through an elicitation
 * form or the two-call fallback, sealed with createRequestStateCodec and bound
 * to company + user + method, with the tool and its arguments in the signed
 * payload (src/confirm.ts). Every refusal leaves the data exactly as it was.
 */
import { env } from "cloudflare:workers";
import { createRequestStateCodec, type ServerContext } from "@modelcontextprotocol/server";
import { beforeAll, describe, expect, it } from "vitest";
import { argsHash, bindValue, type ConfirmState } from "../src/confirm";
import { callTool, type RpcResult, type ToolResult } from "./mcp-client";
import { callConfirmed, confirmationOf, formCall } from "./confirm-helpers";
import { addMember, connect, signUpUser, type SignedUpUser } from "./oauth";
import { setupTwoCompanies, type TwoCompanies } from "./tenancy/companies";

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("Confirm");
}, 120_000);

const textOf = (res: RpcResult<ToolResult>) => res.result?.content[0]?.text ?? res.error?.message ?? "";
const sc = (res: RpcResult<ToolResult>) => res.result?.structuredContent as Record<string, unknown>;

async function isMember(orgId: string, userId: string): Promise<boolean> {
  const row = await env.AUTH_DB.prepare("SELECT COUNT(*) AS n FROM member WHERE organizationId = ? AND userId = ?").bind(orgId, userId).first<{ n: number }>();
  return Number(row?.n) === 1;
}

/** A fresh member of Karachi, someone a test may remove. */
async function newKarachiMember(name: string): Promise<SignedUpUser> {
  const user = await signUpUser(name);
  await addMember(c.karachi.orgId, user.userId, "member");
  return user;
}

async function draftLines(token: string): Promise<number> {
  const draft = sc(await callTool(token, "view_draft", {}))?.draft as { lines: unknown[] } | null | undefined;
  return draft?.lines.length ?? 0;
}

/** Changes one character in the middle of a sealed state, keeping it well formed. */
function tamper(state: string): string {
  const i = Math.floor(state.length / 2);
  return state.slice(0, i) + (state[i] === "A" ? "B" : "A") + state.slice(i + 1);
}

describe("the two-call fallback (clients without elicitation)", () => {
  it("CF-1. remove_member: the first call removes nothing and asks for the email; the second removes", async () => {
    const victim = await newKarachiMember("Victim One");
    const first = await callTool(c.karachi.admin.conn.token, "remove_member", { email: victim.email });
    const needed = confirmationOf(first);
    expect(needed?.expect).toBe(victim.email);
    expect(textOf(first)).toContain("Nothing was changed");
    expect(await isMember(c.karachi.orgId, victim.userId)).toBe(true);

    const second = await callConfirmed(c.karachi.admin.conn.token, "remove_member", { email: victim.email });
    expect(second.result?.isError).toBeFalsy();
    expect(sc(second)).toMatchObject({ removed: victim.email });
    expect(await isMember(c.karachi.orgId, victim.userId)).toBe(false);
  });

  it("CF-2. missing: confirm_text without a token is just another first call", async () => {
    const victim = await newKarachiMember("Victim Two");
    const res = await callTool(c.karachi.admin.conn.token, "remove_member", { email: victim.email, confirm_text: victim.email });
    expect(confirmationOf(res)).toBeDefined();
    expect(await isMember(c.karachi.orgId, victim.userId)).toBe(true);
  });

  it("CF-3. tampered: one changed character and the token is refused", async () => {
    const victim = await newKarachiMember("Victim Three");
    const needed = confirmationOf(await callTool(c.karachi.admin.conn.token, "remove_member", { email: victim.email }))!;
    const res = await callTool(c.karachi.admin.conn.token, "remove_member", {
      email: victim.email,
      confirmation_token: tamper(needed.confirmation_token),
      confirm_text: victim.email,
    });
    expect(res.result?.isError).toBe(true);
    expect(textOf(res)).toMatch(/not valid/);
    expect(await isMember(c.karachi.orgId, victim.userId)).toBe(true);
  });

  it("CF-4. expired: a token sealed with the server's own key but past its expiry is refused", async () => {
    const victim = await newKarachiMember("Victim Four");
    const admin = c.karachi.admin.conn;
    // The same codec and binding as the server, but an expiry already in the past.
    const expiredCodec = createRequestStateCodec<ConfirmState>({ key: env.REQUEST_STATE_KEY, ttlSeconds: -10, bind: bindValue });
    const ctx = {
      mcpReq: { method: "tools/call" },
      http: { authInfo: { extra: { identity: { orgId: admin.orgId, userId: admin.userId } } } },
    } as unknown as ServerContext;
    const state: ConfirmState = { tool: "remove_member", argsHash: await argsHash({ email: victim.email }), expect: victim.email };
    const expired = await expiredCodec.mint(state, ctx);

    const res = await callTool(admin.token, "remove_member", { email: victim.email, confirmation_token: expired, confirm_text: victim.email });
    expect(res.result?.isError).toBe(true);
    expect(textOf(res)).toMatch(/expired/);
    expect(await isMember(c.karachi.orgId, victim.userId)).toBe(true);
  });

  it("CF-5. another user: a second admin of the SAME company can't use the first admin's confirmation", async () => {
    const victim = await newKarachiMember("Victim Five");
    const zaraUser = await signUpUser("Zara Second Admin");
    await addMember(c.karachi.orgId, zaraUser.userId, "admin");
    const zara = await connect(zaraUser.cookie, c.karachi.orgId);

    const needed = confirmationOf(await callTool(c.karachi.admin.conn.token, "remove_member", { email: victim.email }))!;
    const res = await callTool(zara.token, "remove_member", {
      email: victim.email,
      confirmation_token: needed.confirmation_token,
      confirm_text: victim.email,
    });
    expect(res.result?.isError).toBe(true);
    expect(textOf(res)).toMatch(/another user or company/);
    expect(await isMember(c.karachi.orgId, victim.userId)).toBe(true);
  });

  it("CF-6. cross-company replay: Karachi's clear_draft confirmation is refused for Lahore, and Lahore's draft stays", async () => {
    const ben = c.lahore.admin.conn;
    await callTool(ben.token, "add_to_draft", { product: c.lahore.productName, quantity: 1, customer_email: c.lahore.customerEmail });
    expect(await draftLines(ben.token)).toBe(1);

    // Same tool, same (empty) arguments: only the binding tells them apart.
    const karachiConfirmation = confirmationOf(await callTool(c.karachi.admin.conn.token, "clear_draft", {}))!;
    const res = await callTool(ben.token, "clear_draft", {
      confirmation_token: karachiConfirmation.confirmation_token,
      confirm_text: "CLEAR",
    });
    expect(res.result?.isError).toBe(true);
    expect(textOf(res)).toMatch(/another user or company/);
    expect(await draftLines(ben.token)).toBe(1);
  });

  it("CF-7. arguments changed: a confirmation for one member can't remove another", async () => {
    const one = await newKarachiMember("Victim Seven A");
    const two = await newKarachiMember("Victim Seven B");
    const needed = confirmationOf(await callTool(c.karachi.admin.conn.token, "remove_member", { email: one.email }))!;
    const res = await callTool(c.karachi.admin.conn.token, "remove_member", {
      email: two.email,
      confirmation_token: needed.confirmation_token,
      confirm_text: two.email,
    });
    expect(res.result?.isError).toBe(true);
    expect(textOf(res)).toMatch(/changed after it was confirmed/);
    expect(await isMember(c.karachi.orgId, one.userId)).toBe(true);
    expect(await isMember(c.karachi.orgId, two.userId)).toBe(true);
  });

  it("CF-8. the wrong typed word is refused", async () => {
    const victim = await newKarachiMember("Victim Eight");
    const res = await callConfirmed(c.karachi.admin.conn.token, "remove_member", { email: victim.email }, "someone-else@example.com");
    expect(res.result?.isError).toBe(true);
    expect(textOf(res)).toMatch(/does not match/);
    expect(await isMember(c.karachi.orgId, victim.userId)).toBe(true);
  });
});

describe("the elicitation form (2026-07-28 clients that declare elicitation)", () => {
  it("CF-9. clear_draft asks with a one-field form; decline and a wrong word change nothing; CLEAR clears", async () => {
    const sam = c.karachi.member.conn; // a member: clear_draft needs only stockroom:write
    await callTool(sam.token, "add_to_draft", { product: c.karachi.productName, quantity: 2, customer_email: c.karachi.customerEmail });
    expect(await draftLines(sam.token)).toBe(1);

    const ask = await formCall(sam.token, "clear_draft", {});
    expect(ask.result?.resultType).toBe("input_required");
    const state = ask.result!.requestState!;
    expect(typeof state).toBe("string");
    const request = ask.result!.inputRequests!.confirm!;
    expect(request.params?.message).toContain("CLEAR");
    // Only the confirmation word is asked for: never a password, token or payment detail.
    expect(Object.keys((request.params?.requestedSchema as { properties: object }).properties)).toEqual(["confirm"]);

    const declined = await formCall(sam.token, "clear_draft", {}, { requestState: state, action: "decline" });
    expect(declined.result?.isError).toBe(true);
    expect(await draftLines(sam.token)).toBe(1);

    const wrong = await formCall(sam.token, "clear_draft", {}, { requestState: state, answer: "yes please" });
    expect(wrong.result?.isError).toBe(true);
    expect(await draftLines(sam.token)).toBe(1);

    const tampered = await formCall(sam.token, "clear_draft", {}, { requestState: tamper(state), answer: "CLEAR" });
    expect(tampered.error?.code).toBe(-32602); // refused at the seam, before the tool runs
    expect(await draftLines(sam.token)).toBe(1);

    const ok = await formCall(sam.token, "clear_draft", {}, { requestState: state, answer: "clear" });
    expect(ok.result?.isError).toBeFalsy();
    expect(ok.result?.structuredContent).toMatchObject({ cleared: true });
    expect(await draftLines(sam.token)).toBe(0);
  });

  it("CF-10. a form state from another company is refused at the seam", async () => {
    const ask = await formCall(c.karachi.admin.conn.token, "clear_draft", {});
    const res = await formCall(c.lahore.admin.conn.token, "clear_draft", {}, { requestState: ask.result!.requestState!, answer: "CLEAR" });
    expect(res.error?.code).toBe(-32602);
  });
});

describe("add_policy_document confirms only when it REPLACES a document", () => {
  it("CF-11. a new document is saved at once; replacing it asks for the old title first", async () => {
    const rosa = c.karachi.admin.conn.token;
    const created = await callTool(rosa, "add_policy_document", { document_id: "confirm-test", text: "# Returns Policy\n1. Returns within 7 days." });
    expect(created.result?.isError).toBeFalsy();
    expect(sc(created)).toMatchObject({ version: 1, replaced: false });

    const replaceArgs = { document_id: "confirm-test", text: "# Returns Policy v2\n1. Returns within 14 days." };
    const first = await callTool(rosa, "add_policy_document", replaceArgs);
    expect(confirmationOf(first)?.expect).toBe("Returns Policy");

    const replaced = await callConfirmed(rosa, "add_policy_document", replaceArgs);
    expect(replaced.result?.isError).toBeFalsy();
    expect(sc(replaced)).toMatchObject({ version: 2, replaced: true });
  });
});
