/**
 * Step 09, Phase G: what the widget tools send back stays small and readable
 * without a widget (phase-G-plan.txt, items 5 and 6).
 *
 *   G-T1 normal data: the largest call of each widget tool stays under the cap
 *   G-T2 worst case: a company with 201 customers and 201 products. The order
 *        form lists exactly 200 of each (truncated) and still stays under it
 *   G-T3 text fallback: each widget tool's first content block is text that
 *        carries the data itself, for clients that show no widget
 *
 * The cap counts JSON.stringify(result): the text AND structuredContent, the
 * way a host receives them. 130 KB follows the build-mcp-app skill's payload
 * budget (references/payload-budgeting.md).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { callTool, type RpcResult, type ToolResult } from "./mcp-client";
import { connectNewUser, type Connection } from "./oauth";
import { withOwnerTenant } from "./owner-db";
import { insertKnownCompany } from "./sales-fixtures";

const MAX_RESULT_BYTES = 130_000;
const BULK_ROWS = 201; // one more than the form's limit of 200

const textOf = (res: RpcResult<ToolResult>) => res.result?.content[0]?.text ?? res.error?.message ?? "";
const bytes = (res: RpcResult<ToolResult>) => new TextEncoder().encode(JSON.stringify(res.result)).length;

async function call(conn: Connection, tool: string, args: Record<string, unknown>): Promise<RpcResult<ToolResult>> {
  const res = await callTool(conn.token, tool, args);
  expect(res.result?.isError, `${tool} ${JSON.stringify(args)}: ${textOf(res)}`).not.toBe(true);
  return res;
}

let known: Connection;
let bulk: Connection;
beforeAll(async () => {
  known = await connectNewUser("Payload Known");
  await insertKnownCompany(known.orgId);

  bulk = await connectNewUser("Payload Bulk");
  // Test setup writes as the OWNER, scoped to this company; src/ never runs SQL like this.
  await withOwnerTenant(bulk.orgId, async (c) => {
    const tag = bulk.orgId.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12);
    const category = await c.query<{ id: string }>(
      "INSERT INTO public.categories (org_id, name) VALUES ($1, 'Bulk') RETURNING category_id AS id",
      [bulk.orgId],
    );
    await c.query(
      `INSERT INTO public.products (org_id, name, category_id, price)
       SELECT $1, 'Bulk Product ' || lpad(g::text, 3, '0'), $2::bigint, 10 + g
       FROM generate_series(1, $3::int) AS g`,
      [bulk.orgId, category.rows[0]!.id, BULK_ROWS],
    );
    await c.query(
      `INSERT INTO public.customers (org_id, name, email, city)
       SELECT $1, 'Bulk Shop ' || lpad(g::text, 3, '0'), 'bulk' || g || '.' || $2::text || '@shop.example', 'Lahore'
       FROM generate_series(1, $3::int) AS g`,
      [bulk.orgId, tag, BULK_ROWS],
    );
  });
}, 180_000);

describe("widget tool payloads (Phase G)", () => {
  it("G-T1. the largest call of each widget tool stays under 130 KB", async () => {
    const calls: Array<[string, Record<string, unknown>]> = [
      ["list_orders", { limit: 25 }],
      ["get_sales_summary", { by: "month" }],
      ["get_sales_summary", { by: "product", limit: 20 }],
      ["get_sales_summary", { by: "customer", limit: 20 }],
      ["open_order_form", {}],
    ];
    const sizes: string[] = [];
    for (const [tool, args] of calls) {
      const size = bytes(await call(known, tool, args));
      sizes.push(`${tool} ${JSON.stringify(args)} = ${size} bytes`);
      expect(size, `${tool} ${JSON.stringify(args)}`).toBeLessThan(MAX_RESULT_BYTES);
    }
    console.log(`[report] G-T1 ${sizes.join("; ")}`);
  });

  it("G-T2. 201 customers and products: the form lists 200 of each, says so, and stays under 130 KB", async () => {
    const form = await call(bulk, "open_order_form", {});
    const data = form.result!.structuredContent as { customers: unknown[]; products: unknown[]; truncated: boolean };
    expect(data.customers).toHaveLength(200);
    expect(data.products).toHaveLength(200);
    expect(data.truncated).toBe(true);
    expect(textOf(form)).toMatch(/Only the first 200/);
    const formSize = bytes(form);
    expect(formSize).toBeLessThan(MAX_RESULT_BYTES);

    const orders = await call(bulk, "list_orders", { limit: 25 });
    expect(bytes(orders)).toBeLessThan(MAX_RESULT_BYTES);
    console.log(`[report] G-T2 open_order_form (200+200) = ${formSize} bytes`);
  });

  it("G-T3. each widget tool's result starts with a text block that carries the data", async () => {
    const orders = await call(known, "list_orders", { limit: 25 });
    const sales = await call(known, "get_sales_summary", { by: "month" });
    const form = await call(known, "open_order_form", {});
    for (const res of [orders, sales, form]) {
      expect(res.result?.content[0]?.type).toBe("text");
      expect(textOf(res).length).toBeGreaterThan(20);
    }
    expect(textOf(orders)).toContain("K-0004"); // an order number from the fixture
    expect(textOf(sales)).toContain("revenue");
    expect(textOf(sales)).toContain("2026-10"); // a month from the fixture
    expect(textOf(form)).toContain("known.alpha@shop.example"); // a customer email
  });
});
