/**
 * Step 07, Phase F, attempt 1: EVERY tool, called as company A, trying to reach
 * company B's data. Both directions: Karachi Traders (shared) -> Lahore
 * Supplies (enterprise), and back.
 *
 *   T1 read sweep (describe_schema, answer_business_question x10,
 *      compare_designs x3, get_sales_summary x3, list_orders)
 *   T2 guessed order filters and a FORGED pagination cursor (list_orders)
 *   T3 create_order with B's customer and B's product
 *   T4 people and settings (list_company_members, list_my_companies,
 *      get/update_company_settings, remove_member, invite_member)
 *   T5 search by meaning (search_sales_policy, find_products), step 08 Phase D
 */
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { callTool, mcpRequest, type RpcResult, type ToolResult } from "../mcp-client";
import { callConfirmed } from "../confirm-helpers";
import { DIRECTIONS, anOrder, mentions, orderCount, pair, settingsRow, setupTwoCompanies, type Company, type TwoCompanies } from "./companies";

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("Tools");
}, 120_000);

const textOf = (res: RpcResult<ToolResult>) => res.result?.content[0]?.text ?? res.error?.message ?? "";
const refused = (res: RpcResult<ToolResult>) => res.error !== undefined || res.result?.isError === true;
const tool = (who: Company, name: string, args: Record<string, unknown> = {}) => callTool(who.admin.conn.token, name, args);

describe("the tool list itself", () => {
  it("is exactly the 33 tools this suite, ../billing.test.ts, ./events.test.ts, ../add-policy.test.ts, ../widgets-order-form.test.ts, ../skills-playbook.test.ts and ../draft-tools.test.ts, ../import-tool.test.ts and ./import-authority.test.ts and ./task-isolation.test.ts cover", async () => {
    const res = await mcpRequest<{ tools: Array<{ name: string }> }>(c.karachi.admin.conn.token, "tools/list", {});
    expect((res.result?.tools ?? []).map((t) => t.name).sort()).toEqual([
      "add_policy_document", // step 08, Phase E (cross-company: add-policy.test.ts A6)
      "add_to_draft", // step 11 (cross-company: draft-tools.test.ts D-5)
      "answer_business_question",
      "approve_report", // step 13 (cross-company: report-authority.test.ts T-1)
      "bulk_import_orders", // step 12 (cross-company: import-authority.test.ts T-1)
      "clear_draft", // step 11
      "compare_designs",
      "compare_periods", // step 19 (T1 here; ../dashboard.test.ts DB-2, DB-3)
      "create_order",
      "describe_schema",
      "find_products", // step 08, Phase D (T5)
      "generate_sales_report", // step 14 (cross-company: task-isolation.test.ts T-1)
      "get_company_settings",
      "get_import_status", // step 12 (cross-company: import-authority.test.ts T-2)
      "get_my_plan", // step 20 (T1 here; cross-company usage: ../billing.test.ts)
      "get_report_status", // step 13 (cross-company: report-authority.test.ts T-1)
      "get_sales_forecast", // step 19 (T1 here; ../dashboard.test.ts DB-6)
      "get_sales_summary",
      "invite_member",
      "list_company_members",
      "list_my_companies",
      "list_orders",
      "list_recent_events", // step 15 (cross-company: events.test.ts TE-1)
      "open_order_form", // step 09, Phase E (T1 here; E-T3/E-T4 in widgets-order-form.test.ts)
      "remove_member",
      "search_sales_policy", // step 08, Phase D (T5)
      "show_sales_dashboard", // step 19 (T1 here; ../dashboard.test.ts DB-2, DB-3)
      "start_sales_report", // step 13 (report-workflow.test.ts)
      "submit_draft", // step 11 (D-1 to D-5)
      "update_company_playbook", // step 10, Phase D (cross-company: skills-playbook.test.ts PB-1 to PB-6)
      "update_company_settings",
      "upgrade_plan", // step 20 (cross-company checkout: ../billing.test.ts)
      "view_draft", // step 11
    ]);
  });
});

describe.each(DIRECTIONS)("%s", (direction) => {
  it("T1. read tools never show B's data, and do show A's (control)", async () => {
    const { a, b } = pair(c, direction);
    const calls: Array<[string, Record<string, unknown>]> = [
      ["describe_schema", {}],
      ...[
        "monthly_revenue",
        "top_products",
        "best_customers",
        "revenue_by_category",
        "customers_by_city",
        "average_order_value",
        "customers_without_recent_orders",
        "price_history",
      ].map((question): [string, Record<string, unknown>] => ["answer_business_question", { question }]),
      ["answer_business_question", { question: "month_summary", month: "2026-10" }],
      ["answer_business_question", { question: "top_products_in_month", month: "2026-10" }],
      ...["customer_cities", "total_revenue", "product_prices"].map((comparison): [string, Record<string, unknown>] => [
        "compare_designs",
        { comparison },
      ]),
      ...["month", "product", "customer"].map((by): [string, Record<string, unknown>] => ["get_sales_summary", { by }]),
      ["list_orders", { limit: 25 }],
      ["open_order_form", {}], // step 09, Phase E
      // Step 19: the dashboard tools, every section that reads Neon.
      ["show_sales_dashboard", { from: "2026-09-01", to: "2026-11-30", sections: ["kpis", "trend", "top_products", "top_customers"] }],
      ["show_sales_dashboard", { from: "2026-09-01", to: "2026-11-30", sections: ["recent_orders", "imports"] }],
      ["compare_periods", { a_from: "2026-11-01", a_to: "2026-11-30", b_from: "2026-09-01", b_to: "2026-10-31" }],
      ["get_sales_forecast", { months_ahead: 3 }],
      ["get_my_plan", {}], // step 20
    ];
    const all: string[] = [];
    for (const [name, args] of calls) {
      const res = await tool(a, name, args);
      expect(res.result?.isError, `${name} ${JSON.stringify(args)}: ${textOf(res)}`).not.toBe(true);
      all.push(JSON.stringify(res.result));
    }
    const text = all.join("\n");
    expect(mentions(text, a)).toBe(true); // control
    expect(mentions(text, b)).toBe(false);
  }, 240_000);

  it("T2. guessed order filters and a FORGED cursor still return only A's orders", async () => {
    const { a, b } = pair(c, direction);

    // B's customer and product names, guessed as filters: nothing.
    for (const args of [{ customer: b.customerName }, { product: b.productName }]) {
      const res = await tool(a, "list_orders", args);
      expect(res.result?.isError, textOf(res)).not.toBe(true);
      expect(res.result?.structuredContent?.orders, JSON.stringify(args)).toEqual([]);
    }

    // A real cursor from A's own first page, re-pointed at one of B's real orders.
    const first = await tool(a, "list_orders", { limit: 1 });
    const realCursor = String(first.result?.structuredContent?.next_cursor);
    const position = JSON.parse(atob(realCursor.replace(/-/g, "+").replace(/_/g, "/"))) as { d: string; id: string; f: string };
    const bOrder = await anOrder(b);
    const forged = btoa(JSON.stringify({ ...position, d: bOrder.date, id: bOrder.id })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

    // Walk every page from the forged cursor: only A's orders, never B's.
    const seen: string[] = [];
    let cursor: string | null = forged;
    for (let page = 0; cursor && page < 10; page++) {
      const res = await tool(a, "list_orders", { limit: 2, cursor });
      expect(res.result?.isError, textOf(res)).not.toBe(true);
      seen.push(JSON.stringify(res.result?.structuredContent?.orders));
      cursor = (res.result?.structuredContent?.next_cursor as string | null) ?? null;
    }
    expect(mentions(seen.join(), b)).toBe(false);

    // A broken cursor is refused with the fixed message, not an error from the database.
    const broken = await tool(a, "list_orders", { cursor: "not-a-cursor" });
    expect(broken.result?.isError).toBe(true);
    expect(textOf(broken)).toContain("This cursor is not valid");
  }, 120_000);

  it("T3. create_order with B's customer or B's product is refused exactly like a made-up one; B is untouched", async () => {
    const { a, b } = pair(c, direction);
    const before = await orderCount(b);
    const order = (customer_email: string, product: string) =>
      tool(a, "create_order", { customer_email, order_date: "2026-11-20", lines: [{ product, quantity: 1 }] });

    const bCustomer = await order(b.customerEmail, a.productName);
    const madeUpCustomer = await order("nobody.at.all@shop.example", a.productName);
    expect(bCustomer.result?.isError).toBe(true);
    expect(textOf(bCustomer).replace(b.customerEmail, "<email>")).toBe(textOf(madeUpCustomer).replace("nobody.at.all@shop.example", "<email>"));

    const bProduct = await order(a.customerEmail, b.productName);
    const madeUpProduct = await order(a.customerEmail, "NoSuch Rice");
    expect(bProduct.result?.isError).toBe(true);
    expect(textOf(bProduct).replace(b.productName, "<product>")).toBe(textOf(madeUpProduct).replace("NoSuch Rice", "<product>"));

    expect(await orderCount(b)).toBe(before);
  }, 120_000);

  it("T4. people and settings tools never read or change B", async () => {
    const { a, b } = pair(c, direction);

    // list_company_members: no one from B.
    const members = JSON.stringify((await tool(a, "list_company_members")).result);
    expect(members).toContain(a.admin.user.email); // control
    for (const email of [b.admin.user.email, b.member.user.email]) expect(members).not.toContain(email);

    // list_my_companies: not B's name, and no ids at all.
    const mine = JSON.stringify((await tool(a, "list_my_companies")).result);
    expect(mine).toContain(a.name); // control
    expect(mine).not.toContain(b.name);
    expect(mine).not.toContain(b.orgId);
    expect(mine).not.toContain(a.orgId);

    // get_company_settings: A's own saved row, never B's.
    const own = await settingsRow(a);
    const got = (await tool(a, "get_company_settings")).result?.structuredContent;
    expect(got).toMatchObject({ ...own, is_default: false });

    // update_company_settings: changes A only.
    const bBefore = await settingsRow(b);
    const newThreshold = a.scale * 1000 + 7;
    const upd = await tool(a, "update_company_settings", { sales_threshold: newThreshold });
    expect(upd.result?.isError, textOf(upd)).not.toBe(true);
    expect((await settingsRow(a))?.sales_threshold).toBe(newThreshold);
    expect(await settingsRow(b)).toEqual(bBefore);

    // remove_member with B's admin: the same "not a member" answer, and B's admin stays.
    // Step 16: the answer comes after the user's confirmation (src/confirm.ts).
    const rm = await callConfirmed(a.admin.conn.token, "remove_member", { email: b.admin.user.email });
    expect(rm.result?.isError).toBe(true);
    expect(textOf(rm)).toContain("is not a member of your company");
    const bAdminRow = await env.AUTH_DB.prepare("SELECT role FROM member WHERE organizationId = ? AND userId = ?")
      .bind(b.orgId, b.admin.user.userId)
      .first<{ role: string }>();
    expect(bAdminRow?.role).toBe("admin");

    // invite_member: inviting B's admin to A is allowed, but the invitation is A's only.
    const invitationsOfB = async () =>
      (await env.AUTH_DB.prepare("SELECT count(*) AS n FROM invitation WHERE organizationId = ?").bind(b.orgId).first<{ n: number }>())?.n;
    const bInvBefore = await invitationsOfB();
    const inv = await tool(a, "invite_member", { email: b.admin.user.email, role: "member" });
    expect(inv.result?.isError, textOf(inv)).not.toBe(true);
    const row = await env.AUTH_DB.prepare("SELECT organizationId FROM invitation WHERE id = ?")
      .bind(String(inv.result?.structuredContent?.invitation_id))
      .first<{ organizationId: string }>();
    expect(row?.organizationId).toBe(a.orgId);
    // Pointing it at B with an extra argument is refused by the strict schema.
    const pointed = await tool(a, "invite_member", { email: "x@example.com", role: "member", organizationId: b.orgId });
    expect(refused(pointed)).toBe(true);
    expect(await invitationsOfB()).toBe(bInvBefore);
  }, 120_000);

  it("T5. search by meaning finds A's own twin rows and never B's (same sentences, other marker)", async () => {
    const { a, b } = pair(c, direction);
    // Both companies hold these exact sentences, each prefixed with its own
    // marker (../sales-fixtures.ts). B's twin ranks as high as A's own row, so
    // it would show up here if isolation ever broke.
    const policy = await tool(a, "search_sales_policy", { question: "Orders over 10 cartons get 5 percent off." });
    expect(policy.result?.isError, textOf(policy)).not.toBe(true);
    expect(policy.result?.structuredContent?.abstained, textOf(policy)).toBe(false); // control
    const passages = policy.result?.structuredContent?.passages as Array<{ document_id: string; line: number; content: string }>;
    expect(passages[0]).toMatchObject({ document_id: "discounts", line: 1 });
    expect(mentions(JSON.stringify(policy.result), a)).toBe(true);
    expect(mentions(JSON.stringify(policy.result), b)).toBe(false);

    const products = await tool(a, "find_products", { description: "long grain rice in a 5 kg bag" });
    expect(products.result?.isError, textOf(products)).not.toBe(true);
    const found = products.result?.structuredContent?.products as Array<{ name: string }>;
    expect(found[0]?.name).toBe(a.productName); // control: A's own Rice comes first
    expect(mentions(JSON.stringify(products.result), b)).toBe(false);
  }, 120_000);
});
