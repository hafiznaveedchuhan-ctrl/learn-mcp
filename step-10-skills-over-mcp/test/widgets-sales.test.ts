/**
 * Step 09, Phase D: the SalesChart widget and its link to get_sales_summary
 * (phase-D-plan.txt, D4).
 *
 *   D-T1 tools/list: get_sales_summary links the sales chart (both meta keys);
 *        list_orders still links the orders table
 *   D-T2 resources/read: the page is the built HTML, with the MCP Apps mime type,
 *        byte-identical for both companies (it carries no company data)
 *
 * The build checks (self-contained, no external URLs, size cap) and the
 * innerHTML source scan already cover every widget: widgets-build.test.ts and
 * widgets-orders.test.ts C-T3.
 */
import { RESOURCE_MIME_TYPE, RESOURCE_URI_META_KEY } from "@modelcontextprotocol/ext-apps/server";
import { beforeAll, describe, expect, it } from "vitest";
import salesChartHtml from "../widgets/dist/sales-chart.html?raw";
import { ORDERS_TABLE_URI, SALES_CHART_URI } from "../src/widgets";
import { mcpRequest } from "./mcp-client";
import { setupTwoCompanies, type TwoCompanies } from "./tenancy/companies";

interface ListedTool {
  name: string;
  _meta?: Record<string, unknown> & { ui?: { resourceUri?: string } };
}

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("Charts");
}, 120_000);

describe("SalesChart widget (Phase D)", () => {
  it("D-T1. tools/list: get_sales_summary links ui://stockroom/sales-chart.html; list_orders keeps the orders table", async () => {
    const res = await mcpRequest<{ tools: ListedTool[] }>(c.karachi.admin.conn.token, "tools/list", {});
    expect(res.error).toBeUndefined();
    const tools = res.result?.tools ?? [];
    const summary = tools.find((t) => t.name === "get_sales_summary");
    expect(summary?._meta?.ui?.resourceUri).toBe(SALES_CHART_URI);
    // The legacy key some hosts still read carries the same URI (registerAppTool writes both).
    expect(summary?._meta?.[RESOURCE_URI_META_KEY]).toBe(SALES_CHART_URI);
    expect(tools.find((t) => t.name === "list_orders")?._meta?.ui?.resourceUri).toBe(ORDERS_TABLE_URI);
  });

  it("D-T2. resources/read: the built chart page, MCP Apps mime type, byte-identical for both companies", async () => {
    const texts: string[] = [];
    for (const company of [c.karachi, c.lahore]) {
      const res = await mcpRequest<{ contents: Array<{ uri: string; mimeType?: string; text?: string }> }>(
        company.admin.conn.token,
        "resources/read",
        { uri: SALES_CHART_URI },
        // The 2026-07-28 spec requires an Mcp-Name header equal to params.uri on resources/read.
        SALES_CHART_URI,
      );
      expect(res.error, `${company.key} resources/read`).toBeUndefined();
      const contents = res.result?.contents ?? [];
      expect(contents).toHaveLength(1);
      expect(contents[0]!.uri).toBe(SALES_CHART_URI);
      expect(contents[0]!.mimeType).toBe(RESOURCE_MIME_TYPE);
      expect(contents[0]!.text).toBe(salesChartHtml);
      texts.push(contents[0]!.text!);
    }
    expect(texts[0]).toBe(texts[1]);
    // And the page never names either company.
    for (const company of [c.karachi, c.lahore]) expect(texts[0]).not.toContain(company.orgId);
  });
});
