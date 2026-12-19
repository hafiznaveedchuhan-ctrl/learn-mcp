/**
 * Step 09, Phase C: the OrdersTable widget and its link to list_orders
 * (phase-C-plan.txt, C4).
 *
 *   C-T1 tools/list: ONLY list_orders links a ui:// page, and it is the orders table
 *   C-T2 resources/read: the page is the built HTML, with the MCP Apps mime type,
 *        byte-identical for both companies (it carries no company data)
 *   C-T3 widget source: no way to write HTML from a string (innerHTML and friends)
 */
import { RESOURCE_MIME_TYPE, RESOURCE_URI_META_KEY } from "@modelcontextprotocol/ext-apps/server";
import { beforeAll, describe, expect, it } from "vitest";
import ordersTableHtml from "../widgets/dist/orders-table.html?raw";
import { ORDERS_TABLE_URI } from "../src/widgets";
import { mcpRequest } from "./mcp-client";
import { setupTwoCompanies, type TwoCompanies } from "./tenancy/companies";

interface ListedTool {
  name: string;
  _meta?: Record<string, unknown> & { ui?: { resourceUri?: string } };
}

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("Widgets");
}, 120_000);

describe("OrdersTable widget (Phase C)", () => {
  // Phase D changed the last check: get_sales_summary now links the sales chart too.
  it("C-T1. tools/list: list_orders links ui://stockroom/orders-table.html; only the widget tools link a page", async () => {
    const res = await mcpRequest<{ tools: ListedTool[] }>(c.karachi.admin.conn.token, "tools/list", {});
    expect(res.error).toBeUndefined();
    const tools = res.result?.tools ?? [];
    const listOrders = tools.find((t) => t.name === "list_orders");
    expect(listOrders?._meta?.ui?.resourceUri).toBe(ORDERS_TABLE_URI);
    // The legacy key some hosts still read carries the same URI (registerAppTool writes both).
    expect(listOrders?._meta?.[RESOURCE_URI_META_KEY]).toBe(ORDERS_TABLE_URI);
    const linked = tools.filter((t) => t._meta?.ui?.resourceUri !== undefined || t._meta?.[RESOURCE_URI_META_KEY] !== undefined);
    // Step 14 links the two report tools to the TaskStatus widget; step 19 links the three dashboard tools.
    expect(linked.map((t) => t.name).sort()).toEqual([
      "compare_periods",
      "generate_sales_report",
      "get_my_plan", // step 20: the plan card
      "get_report_status",
      "get_sales_forecast",
      "get_sales_summary",
      "list_orders",
      "open_order_form",
      "show_sales_dashboard",
    ]);
    for (const name of ["generate_sales_report", "get_report_status"]) {
      expect(tools.find((t) => t.name === name)?._meta?.ui?.resourceUri).toBe("ui://stockroom/task-status.html");
    }
  });

  it("C-T2. resources/read: the built page, MCP Apps mime type, byte-identical for both companies", async () => {
    const texts: string[] = [];
    for (const company of [c.karachi, c.lahore]) {
      const res = await mcpRequest<{ contents: Array<{ uri: string; mimeType?: string; text?: string }> }>(
        company.admin.conn.token,
        "resources/read",
        { uri: ORDERS_TABLE_URI },
        // The 2026-07-28 spec requires an Mcp-Name header equal to params.uri on resources/read.
        ORDERS_TABLE_URI,
      );
      expect(res.error, `${company.key} resources/read`).toBeUndefined();
      const contents = res.result?.contents ?? [];
      expect(contents).toHaveLength(1);
      expect(contents[0]!.uri).toBe(ORDERS_TABLE_URI);
      expect(contents[0]!.mimeType).toBe(RESOURCE_MIME_TYPE);
      expect(contents[0]!.text).toBe(ordersTableHtml);
      texts.push(contents[0]!.text!);
    }
    expect(texts[0]).toBe(texts[1]);
    // And the page never names either company.
    for (const company of [c.karachi, c.lahore]) expect(texts[0]).not.toContain(company.orgId);
  });

  it("C-T3. widget source never writes HTML from a string", () => {
    const sources = import.meta.glob<string>("../widgets/src/**/*.{ts,tsx,html}", { query: "?raw", import: "default", eager: true });
    const files = Object.keys(sources);
    expect(files.length).toBeGreaterThan(0);
    const forbidden = [
      /\binnerHTML\b/,
      /\bouterHTML\b/,
      /\bdangerouslySetInnerHTML\b/,
      /\binsertAdjacentHTML\b/,
      /\bdocument\.write\b/,
      /\beval\s*\(/,
      /\bnew\s+Function\b/,
    ];
    for (const [file, text] of Object.entries(sources)) {
      for (const pattern of forbidden) expect(text, `${file} uses ${pattern}`).not.toMatch(pattern);
    }
  });
});
