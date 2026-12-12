/**
 * Step 09, Phase E: the OrderForm widget, open_order_form and the create path
 * the form uses (phase-E-plan.txt).
 *
 *   E-T1 tools/list: open_order_form links the order form (both meta keys),
 *        is read-only and takes no input at all
 *   E-T2 resources/read: the page is the built HTML, with the MCP Apps mime type,
 *        byte-identical for both companies (it carries no company data)
 *   E-T3 cross-tenant: each company's form lists only its own customers and
 *        products (both directions)
 *   E-T4 cross-tenant: what the form sends to create_order. Choices copied from
 *        the OTHER company's form are refused and nothing is written there;
 *        the caller's own choices work (control)
 */
import { RESOURCE_MIME_TYPE, RESOURCE_URI_META_KEY } from "@modelcontextprotocol/ext-apps/server";
import { beforeAll, describe, expect, it } from "vitest";
import orderFormHtml from "../widgets/dist/order-form.html?raw";
import { ORDER_FORM_URI } from "../src/widgets";
import { callTool, mcpRequest, type RpcResult, type ToolResult } from "./mcp-client";
import { DIRECTIONS, mentions, orderCount, pair, setupTwoCompanies, type Company, type TwoCompanies } from "./tenancy/companies";

interface ListedTool {
  name: string;
  annotations?: Record<string, boolean>;
  inputSchema: { properties?: Record<string, unknown> };
  _meta?: Record<string, unknown> & { ui?: { resourceUri?: string } };
}

interface FormChoices {
  customers: Array<{ customer: string; email: string; city: string }>;
  products: Array<{ product: string; price: number }>;
  max_lines: number;
  truncated: boolean;
}

const textOf = (res: RpcResult<ToolResult>) => res.result?.content[0]?.text ?? res.error?.message ?? "";
/** What the widget does before sending a value back: drop the «» the server wraps user text in. */
const raw = (value: string) => value.replace(/^«([\s\S]*)»$/, "$1");

async function formOf(who: Company): Promise<FormChoices> {
  const res = await callTool(who.admin.conn.token, "open_order_form", {});
  expect(res.result?.isError, textOf(res)).not.toBe(true);
  return res.result!.structuredContent as unknown as FormChoices;
}

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("Forms");
}, 120_000);

describe("OrderForm widget (Phase E)", () => {
  it("E-T1. tools/list: open_order_form links ui://stockroom/order-form.html, is read-only and takes no input", async () => {
    const res = await mcpRequest<{ tools: ListedTool[] }>(c.karachi.admin.conn.token, "tools/list", {});
    expect(res.error).toBeUndefined();
    const form = (res.result?.tools ?? []).find((t) => t.name === "open_order_form");
    expect(form?._meta?.ui?.resourceUri).toBe(ORDER_FORM_URI);
    expect(form?._meta?.[RESOURCE_URI_META_KEY]).toBe(ORDER_FORM_URI);
    expect(form?.annotations?.readOnlyHint).toBe(true);
    expect(Object.keys(form?.inputSchema.properties ?? {})).toEqual([]);
  });

  it("E-T2. resources/read: the built form page, MCP Apps mime type, byte-identical for both companies", async () => {
    const texts: string[] = [];
    for (const company of [c.karachi, c.lahore]) {
      const res = await mcpRequest<{ contents: Array<{ uri: string; mimeType?: string; text?: string }> }>(
        company.admin.conn.token,
        "resources/read",
        { uri: ORDER_FORM_URI },
        // The 2026-07-28 spec requires an Mcp-Name header equal to params.uri on resources/read.
        ORDER_FORM_URI,
      );
      expect(res.error, `${company.key} resources/read`).toBeUndefined();
      const contents = res.result?.contents ?? [];
      expect(contents).toHaveLength(1);
      expect(contents[0]!.mimeType).toBe(RESOURCE_MIME_TYPE);
      expect(contents[0]!.text).toBe(orderFormHtml);
      texts.push(contents[0]!.text!);
    }
    expect(texts[0]).toBe(texts[1]);
    for (const company of [c.karachi, c.lahore]) expect(texts[0]).not.toContain(company.orgId);
  });
});

describe.each(DIRECTIONS)("%s", (direction) => {
  it("E-T3. the form lists only A's customers and products, never B's", async () => {
    const { a, b } = pair(c, direction);
    const form = await formOf(a);
    expect(form.max_lines).toBe(20);
    expect(form.customers.length).toBeGreaterThan(0);
    expect(form.products.length).toBeGreaterThan(0);
    const text = JSON.stringify(form);
    expect(mentions(text, a)).toBe(true); // control
    expect(mentions(text, b)).toBe(false);
    expect(text).not.toContain(b.customerEmail);
  });

  it("E-T4. create_order with choices from B's form is refused and writes nothing; A's own choices work", async () => {
    const { a, b } = pair(c, direction);
    const mine = await formOf(a);
    const theirs = await formOf(b);
    const myEmail = raw(mine.customers[0]!.email);
    const myProduct = raw(mine.products[0]!.product);
    const theirEmail = raw(theirs.customers[0]!.email);
    const theirProduct = raw(theirs.products[0]!.product);
    const bBefore = await orderCount(b);
    const aBefore = await orderCount(a);

    // B's customer: no header is inserted.
    const otherCustomer = await callTool(a.admin.conn.token, "create_order", {
      customer_email: theirEmail,
      lines: [{ product: myProduct, quantity: 1 }],
    });
    expect(otherCustomer.result?.isError).toBe(true);
    expect(textOf(otherCustomer)).toMatch(/No customer with the email/);

    // A's customer with B's product: the whole order is rolled back.
    const otherProduct = await callTool(a.admin.conn.token, "create_order", {
      customer_email: myEmail,
      lines: [{ product: theirProduct, quantity: 1 }],
    });
    expect(otherProduct.result?.isError).toBe(true);
    expect(textOf(otherProduct)).toMatch(/Unknown product/);
    expect(await orderCount(a)).toBe(aBefore);
    expect(await orderCount(b)).toBe(bBefore);

    // Control: A's own form choices create one order in A only.
    const ok = await callTool(a.admin.conn.token, "create_order", {
      customer_email: myEmail,
      lines: [{ product: myProduct, quantity: 2 }],
    });
    expect(ok.result?.isError, textOf(ok)).not.toBe(true);
    expect(await orderCount(a)).toBe(aBefore + 1);
    expect(await orderCount(b)).toBe(bBefore);
  }, 120_000);
});
