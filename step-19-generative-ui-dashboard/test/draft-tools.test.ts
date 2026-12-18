/**
 * Step 11: the draft-order tools over MCP, with real tokens (README prompts 4, 5).
 *
 *   D-1 a draft built over several calls is submitted as ONE order, priced from
 *       the catalog, and the draft is empty afterwards
 *   D-2 submit is idempotent: a retry after "saved but not cleared", and two
 *       submits at the same moment, still make one order
 *   D-3 a failing submit saves nothing and keeps the draft
 *   D-4 the rate limit through a tool: the 21st write in a minute is refused,
 *       says when to retry, and changes nothing
 *   D-5 one person in two companies has two separate drafts; submitting in one
 *       company never writes into the other
 *   D-6 the four tools' annotations
 */
import { runInDurableObject } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import type { CallContext, TenantContext } from "../src/identity";
import { WRITE_LIMIT, type UserState } from "../src/user-state";
import { userStateFor } from "../src/user-state-client";
import { callTool, mcpRequest, type RpcResult, type ToolResult } from "./mcp-client";
import { callConfirmed } from "./confirm-helpers";
import { addMember, connect } from "./oauth";
import { orderCount, setupTwoCompanies, type TwoCompanies } from "./tenancy/companies";

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("Drafts");
}, 120_000);

const textOf = (res: RpcResult<ToolResult>) => res.result?.content[0]?.text ?? res.error?.message ?? "";
const refused = (res: RpcResult<ToolResult>) => res.error !== undefined || res.result?.isError === true;
const sc = (res: RpcResult<ToolResult>) => res.result?.structuredContent as Record<string, unknown>;

/** The tool-call context for a connected person, to reach their UserState object directly. */
function ctxOf(conn: { orgId: string; userId: string }): CallContext {
  const identity: TenantContext = { orgId: conn.orgId, userId: conn.userId, role: "admin", tier: "shared", database: "HYPERDRIVE", requestId: "test" };
  return { http: { authInfo: { token: "test", clientId: "test", scopes: [], extra: { identity } } } };
}

describe("draft orders", () => {
  it("D-1. a draft built over three calls becomes ONE order, and the draft is then empty", async () => {
    const rosa = c.karachi.admin.conn.token;
    const before = await orderCount(c.karachi);
    expect(refused(await callTool(rosa, "add_to_draft", { product: c.karachi.productName, quantity: 2, customer_email: c.karachi.customerEmail }))).toBe(false);
    expect(refused(await callTool(rosa, "add_to_draft", { product: c.karachi.productName, quantity: 3 }))).toBe(false);
    const view = await callTool(rosa, "view_draft");
    const draft = (sc(view).draft as { lines: Array<{ quantity: number }>; line_count: number }) ?? { lines: [], line_count: 0 };
    expect(draft.line_count).toBe(1);
    expect(draft.lines[0]!.quantity).toBe(5); // 2 + 3: the same product adds up

    const submit = await callTool(rosa, "submit_draft");
    expect(refused(submit), textOf(submit)).toBe(false);
    const order = sc(submit) as { order_number: string; lines: Array<{ quantity: number; unit_price: number; line_total: number }>; already_created: boolean };
    expect(order.already_created).toBe(false);
    expect(order.lines[0]!.quantity).toBe(5);
    expect(order.lines[0]!.line_total).toBeCloseTo(order.lines[0]!.unit_price * 5, 2);
    expect(await orderCount(c.karachi)).toBe(before + 1);
    expect(sc(await callTool(rosa, "view_draft")).draft).toBeNull();
  }, 90_000);

  it("D-2. a retry after 'saved but not cleared', and two submits at once, never make a second order", async () => {
    const rosa = c.karachi.admin.conn;
    await callTool(rosa.token, "add_to_draft", { product: c.karachi.productName, quantity: 1, customer_email: c.karachi.customerEmail });
    const stub = userStateFor(ctxOf(rosa));
    const saved = (await stub.getDraft())!;
    const before = await orderCount(c.karachi);

    const first = await callTool(rosa.token, "submit_draft");
    expect(refused(first), textOf(first)).toBe(false);
    // Play the crash: put the same draft (same id) back, as if clearing had failed.
    await runInDurableObject(stub, (_o: UserState, state) => {
      state.storage.sql.exec("INSERT INTO draft (singleton, id, customer_email, updated_at) VALUES (1, ?, ?, ?)", saved.id, saved.customer_email, Date.now());
      for (const l of saved.lines) state.storage.sql.exec("INSERT INTO draft_lines (product, quantity) VALUES (?, ?)", l.product, l.quantity);
    });
    const retry = await callTool(rosa.token, "submit_draft");
    expect(refused(retry), textOf(retry)).toBe(false);
    expect(sc(retry).already_created).toBe(true);
    expect(sc(retry).order_number).toBe(sc(first).order_number);
    expect(await orderCount(c.karachi)).toBe(before + 1);
    expect(await stub.getDraft()).toBeNull(); // the retry cleared it

    // Two submits of one new draft at the same moment: still one order.
    await callTool(rosa.token, "add_to_draft", { product: c.karachi.productName, quantity: 4, customer_email: c.karachi.customerEmail });
    const both = await Promise.all([callTool(rosa.token, "submit_draft"), callTool(rosa.token, "submit_draft")]);
    const numbers = new Set(both.filter((r) => !refused(r)).map((r) => sc(r).order_number));
    expect(numbers.size).toBe(1); // one order number, whether the other call saw it or found the draft empty
    expect(await orderCount(c.karachi)).toBe(before + 2);
  }, 120_000);

  it("D-3. an unknown product: nothing is saved and the draft is kept to be fixed", async () => {
    const lahore = c.lahore.admin.conn.token;
    const before = await orderCount(c.lahore);
    await callTool(lahore, "add_to_draft", { product: "No Such Product", quantity: 1, customer_email: c.lahore.customerEmail });
    const res = await callTool(lahore, "submit_draft");
    expect(refused(res)).toBe(true);
    expect(textOf(res)).toMatch(/Unknown product/);
    expect(textOf(res)).toMatch(/draft was kept/);
    expect(await orderCount(c.lahore)).toBe(before);
    expect(sc(await callTool(lahore, "view_draft")).draft).not.toBeNull();
    await callConfirmed(lahore, "clear_draft", {});
    expect(sc(await callTool(lahore, "view_draft")).draft).toBeNull();
  }, 90_000);

  it("D-4. the 21st write call in a minute is refused, says when to retry, and changes nothing", async () => {
    const sam = c.karachi.member.conn.token; // nobody else in this file writes as Sam
    // Step 16: all at once, so the 20 calls land inside one window even when
    // each is slow (every write tool call also writes an audit row in Neon).
    const writes = await Promise.all(
      Array.from({ length: WRITE_LIMIT }, (_, i) => callTool(sam, "add_to_draft", { product: `Line ${i + 1}`, quantity: 1 })),
    );
    for (const ok of writes) expect(refused(ok), textOf(ok)).toBe(false);
    const over = await callTool(sam, "add_to_draft", { product: "Line 21", quantity: 1 });
    expect(refused(over)).toBe(true);
    expect(textOf(over)).toMatch(/Rate limit reached: at most 20 write calls per user per 60 seconds\. Try again in \d+ second/);
    expect(textOf(over)).toMatch(/changed nothing/);
    // Every write tool checks the same limit first (create_order here).
    const order = await callTool(sam, "create_order", { customer_email: c.karachi.customerEmail, lines: [{ product: c.karachi.productName, quantity: 1 }] });
    expect(textOf(order)).toMatch(/Rate limit reached/);
    // Reading is not limited, and the 21st line was never added.
    const view = await callTool(sam, "view_draft");
    expect(refused(view)).toBe(false);
    expect((sc(view).draft as { line_count: number }).line_count).toBe(WRITE_LIMIT);
  }, 120_000);

  it("D-5. one person in two companies: two separate drafts, and no write crosses companies", async () => {
    // Rosa (Karachi's admin) also joins Lahore as a member and connects there.
    await addMember(c.lahore.orgId, c.karachi.admin.user.userId, "member");
    const rosaInLahore = await connect(c.karachi.admin.user.cookie, c.lahore.orgId);
    const rosaInKarachi = c.karachi.admin.conn.token;
    expect(rosaInLahore.userId).toBe(c.karachi.admin.conn.userId);

    await callTool(rosaInKarachi, "add_to_draft", { product: c.karachi.productName, quantity: 7, customer_email: c.karachi.customerEmail });
    expect(sc(await callTool(rosaInLahore.token, "view_draft")).draft).toBeNull();

    // A Karachi customer and product, submitted in Lahore: refused, nothing written in either company.
    const karachiBefore = await orderCount(c.karachi);
    const lahoreBefore = await orderCount(c.lahore);
    await callTool(rosaInLahore.token, "add_to_draft", { product: c.karachi.productName, quantity: 1, customer_email: c.karachi.customerEmail });
    const res = await callTool(rosaInLahore.token, "submit_draft");
    expect(refused(res)).toBe(true);
    expect(await orderCount(c.karachi)).toBe(karachiBefore);
    expect(await orderCount(c.lahore)).toBe(lahoreBefore);
    // Rosa's Karachi draft is untouched by all of that.
    const karachiDraft = sc(await callTool(rosaInKarachi, "view_draft")).draft as { lines: Array<{ quantity: number }> };
    expect(karachiDraft.lines[0]!.quantity).toBe(7);
  }, 120_000);

  it("D-6. annotations: view read-only; add not idempotent; clear destructive; submit idempotent", async () => {
    const res = await mcpRequest<{ tools: Array<{ name: string; annotations?: Record<string, boolean>; inputSchema: { properties?: object } }> }>(
      c.karachi.admin.conn.token,
      "tools/list",
      {},
    );
    const byName = new Map((res.result?.tools ?? []).map((t) => [t.name, t]));
    const a = (n: string) => byName.get(n)?.annotations ?? {};
    expect(a("view_draft")).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    expect(a("add_to_draft")).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
    expect(a("clear_draft")).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false });
    expect(a("submit_draft")).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    // No company or user ever goes in as input.
    for (const n of ["add_to_draft", "view_draft", "clear_draft", "submit_draft"]) {
      const props = Object.keys(byName.get(n)?.inputSchema.properties ?? {});
      expect(props.filter((p) => /org|company|user/i.test(p))).toEqual([]);
    }
  }, 60_000);
});
