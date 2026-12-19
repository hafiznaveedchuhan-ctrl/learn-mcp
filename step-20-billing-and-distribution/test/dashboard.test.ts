/**
 * Step 19: the generative-UI dashboard (DASHBOARD.md).
 *
 *   DB-1 tools/list: the three dashboard tools link ui://stockroom/dashboard.html,
 *        are read-only, and refuse an orgId (strict input)
 *   DB-2 show_sales_dashboard: the numbers worked out BY HAND from the fixture,
 *        each company its own (Lahore's fixture is Karachi's x2)
 *   DB-3 every result is the approved shape (dashboardSchema), small, and names
 *        only its own company
 *   DB-4 named periods, bad argument mixes and the draft and imports sections
 *   DB-5 compare_periods: two hand-worked periods
 *   DB-6 get_sales_forecast: every future bar is an estimate; the fit is linear,
 *        so Lahore's estimate is exactly twice Karachi's
 *   DB-7 resources/read: the dashboard page is byte-identical for both companies
 *   DB-8 the period and forecast helpers, with numbers worked out by hand
 *   DB-9 the sales-dashboard skill: shared, and every tool it drives exists and only reads
 *
 * Fixture (test/sales-fixtures.ts, scale 1): Sep 250 (1 order), Oct 280
 * (2 orders: 100 + 180), Nov 620 (1 order). Rice sold 100 + 500 in Oct-Nov,
 * Tea 180 + 120.
 */
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { beforeAll, describe, expect, it } from "vitest";
import dashboardHtml from "../widgets/dist/dashboard.html?raw";
import salesDashboardMd from "../skills/sales-dashboard/SKILL.md?raw";
import { customPeriod, linearForecast, namedPeriod } from "../src/dashboard";
import { dashboardSchema, type Block, type Dashboard } from "../src/dashboard-schema";
import { DASHBOARD_URI } from "../src/widgets";
import { callTool, mcpRequest } from "./mcp-client";
import { mentions, setupTwoCompanies, type Company, type TwoCompanies } from "./tenancy/companies";

const DASHBOARD_TOOLS = ["show_sales_dashboard", "compare_periods", "get_sales_forecast"] as const;

interface ListedTool {
  name: string;
  _meta?: { ui?: { resourceUri?: string } };
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
}

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("Dash");
}, 120_000);

/** Calls a dashboard tool and returns its checked structuredContent. */
async function dashboardOf(company: Company, tool: string, args: Record<string, unknown>): Promise<{ dashboard: Dashboard; text: string; bytes: number }> {
  const res = await callTool(company.admin.conn.token, tool, args);
  expect(res.error, `${company.key} ${tool}`).toBeUndefined();
  expect(res.result?.isError, `${company.key} ${tool}: ${res.result?.content[0]?.text}`).toBeFalsy();
  const parsed = dashboardSchema.safeParse(res.result?.structuredContent);
  expect(parsed.success, `${company.key} ${tool} returns the approved shape`).toBe(true);
  return {
    dashboard: parsed.data!,
    text: res.result?.content[0]?.text ?? "",
    bytes: JSON.stringify(res.result?.structuredContent).length,
  };
}

const kpi = (d: Dashboard, title: string) =>
  d.blocks.find((b): b is Extract<Block, { type: "kpi" }> => b.type === "kpi" && b.title.startsWith(title));

describe("Dashboard tools (step 19)", () => {
  it("DB-1. tools/list: three read-only tools on the dashboard widget, and an orgId is refused", async () => {
    const res = await mcpRequest<{ tools: ListedTool[] }>(c.karachi.member.conn.token, "tools/list", {});
    expect(res.error).toBeUndefined();
    const tools = res.result?.tools ?? [];
    for (const name of DASHBOARD_TOOLS) {
      const tool = tools.find((t) => t.name === name);
      expect(tool, name).toBeDefined();
      expect(tool?._meta?.ui?.resourceUri, name).toBe(DASHBOARD_URI);
      expect(tool?.annotations?.readOnlyHint, name).toBe(true);
      expect(tool?.annotations?.destructiveHint, name).toBe(false);
    }
    // The company comes only from the token: a company id in the arguments is an error, not a filter.
    const refused = await callTool(c.karachi.admin.conn.token, "show_sales_dashboard", { orgId: c.lahore.orgId });
    expect(refused.result?.isError ?? refused.error !== undefined).toBe(true);
    expect(JSON.stringify(refused)).not.toContain(c.lahore.marker);
  });

  it("DB-2. show_sales_dashboard: hand-worked numbers, each company its own", async () => {
    for (const company of [c.karachi, c.lahore]) {
      const s = company.scale;
      const { dashboard, text } = await dashboardOf(company, "show_sales_dashboard", { from: "2026-10-01", to: "2026-11-30" });
      expect(dashboard.view).toBe("dashboard");
      expect(dashboard.period).toEqual({ name: "custom", label: "2026-10-01 to 2026-11-30", from: "2026-10-01", to: "2026-11-30" });
      // Cards: Oct-Nov against the 61 days before (Aug-Sep: only O1).
      expect(kpi(dashboard, "Revenue")).toMatchObject({ value: 900 * s, previous: 250 * s });
      expect(kpi(dashboard, "Orders")).toMatchObject({ value: 3, previous: 1 });
      expect(kpi(dashboard, "Average order value")).toMatchObject({ value: 300 * s, previous: 250 * s });
      // Trend chart: one bar per month.
      const trend = dashboard.blocks.find((b) => b.type === "chart" && b.layout === "months");
      expect(trend?.type === "chart" && trend.bars.map((b) => [b.label, b.value])).toEqual([
        ["2026-10", 280 * s],
        ["2026-11", 620 * s],
      ]);
      // Top products (ranked chart) and top customers (table).
      const products = dashboard.blocks.find((b) => b.type === "chart" && b.layout === "ranked");
      expect(products?.type === "chart" && products.bars.map((b) => b.value)).toEqual([600 * s, 300 * s]);
      expect(products?.type === "chart" && products.bars[0]!.label).toContain(`${company.marker} Rice`);
      const customers = dashboard.blocks.find((b) => b.type === "table");
      expect(customers?.type === "table" && customers.rows.map((r) => r.spend)).toEqual([620 * s, 180 * s, 100 * s]);
      expect(text).toContain(`Revenue: ${900 * s}`);
    }
  });

  it("DB-3. every dashboard is the approved shape, small, and never names the other company", async () => {
    for (const [company, other] of [
      [c.karachi, c.lahore],
      [c.lahore, c.karachi],
    ] as const) {
      const all = { from: "2026-09-01", to: "2026-11-30", sections: ["kpis", "trend", "top_customers", "recent_orders"] };
      const { dashboard, bytes } = await dashboardOf(company, "show_sales_dashboard", all);
      expect(dashboard.blocks.length).toBeGreaterThan(0);
      expect(bytes, "the payload stays small (lesson 20.8)").toBeLessThan(20_000);
      expect(mentions(JSON.stringify(dashboard), other), `${company.key} sees no ${other.key} data`).toBe(false);
      expect(JSON.stringify(dashboard)).toContain(company.marker);
    }
  });

  it("DB-4. named periods, bad mixes, and the draft and imports sections", async () => {
    const named = await dashboardOf(c.karachi, "show_sales_dashboard", { period: "last_quarter", sections: ["kpis"] });
    expect(named.dashboard.period?.name).toBe("last_quarter");

    const both = await callTool(c.karachi.admin.conn.token, "show_sales_dashboard", { period: "this_month", from: "2026-10-01", to: "2026-10-31" });
    expect(both.result?.isError).toBe(true);
    const half = await callTool(c.karachi.admin.conn.token, "show_sales_dashboard", { from: "2026-10-01" });
    expect(half.result?.isError).toBe(true);
    const tooMany = await callTool(c.karachi.admin.conn.token, "show_sales_dashboard", {
      sections: ["kpis", "trend", "top_products", "top_customers", "draft"],
    });
    expect(tooMany.result?.isError ?? tooMany.error !== undefined).toBe(true);

    // The admin has no draft and no imports yet: the screen says so instead of showing nothing.
    const mine = await dashboardOf(c.karachi, "show_sales_dashboard", { sections: ["imports", "draft"] });
    expect(mine.dashboard.blocks.some((b) => b.type === "table" && b.title === "My recent imports" && b.rows.length === 0)).toBe(true);
    expect(mine.dashboard.blocks.some((b) => b.type === "text" && b.text.includes("no draft order"))).toBe(true);
  });

  it("DB-5. compare_periods: November against October, worked out by hand", async () => {
    for (const company of [c.karachi, c.lahore]) {
      const s = company.scale;
      const { dashboard } = await dashboardOf(company, "compare_periods", {
        a_from: "2026-11-01",
        a_to: "2026-11-30",
        b_from: "2026-10-01",
        b_to: "2026-10-31",
      });
      expect(dashboard.view).toBe("comparison");
      expect(kpi(dashboard, "Revenue")).toMatchObject({ value: 620 * s, previous: 280 * s });
      expect(kpi(dashboard, "Orders")).toMatchObject({ value: 1, previous: 2 });
      expect(kpi(dashboard, "Average order")).toMatchObject({ value: 620 * s, previous: 140 * s });
    }
    const swapped = await callTool(c.karachi.admin.conn.token, "compare_periods", {
      a_from: "2026-11-30",
      a_to: "2026-11-01",
      b_from: "2026-10-01",
      b_to: "2026-10-31",
    });
    expect(swapped.result?.isError).toBe(true);
  });

  it("DB-6. get_sales_forecast: estimates are marked, and the linear fit scales with each company's own data", async () => {
    const karachi = await dashboardOf(c.karachi, "get_sales_forecast", { months_ahead: 3 });
    const lahore = await dashboardOf(c.lahore, "get_sales_forecast", { months_ahead: 3 });
    for (const result of [karachi, lahore]) {
      expect(result.dashboard.view).toBe("forecast");
      expect(result.text).toContain("ESTIMATED");
      const chart = result.dashboard.blocks.find((b) => b.type === "chart");
      expect(chart?.type === "chart" && chart.bars.filter((b) => b.estimate === true)).toHaveLength(3);
      expect(chart?.type === "chart" && chart.bars.filter((b) => b.estimate !== true)).toHaveLength(6);
      expect(result.dashboard.blocks.some((b) => b.type === "text" && b.text.includes("not a promise"))).toBe(true);
    }
    const k = kpi(karachi.dashboard, "Forecast revenue")!;
    const l = kpi(lahore.dashboard, "Forecast revenue")!;
    expect(l.value).toBeCloseTo(2 * k.value, 1);
  });

  it("DB-7. resources/read: the dashboard page, MCP Apps mime type, byte-identical for both companies", async () => {
    const texts: string[] = [];
    for (const company of [c.karachi, c.lahore]) {
      const res = await mcpRequest<{ contents: Array<{ uri: string; mimeType?: string; text?: string }> }>(
        company.admin.conn.token,
        "resources/read",
        { uri: DASHBOARD_URI },
        DASHBOARD_URI,
      );
      expect(res.error, `${company.key} resources/read`).toBeUndefined();
      const page = res.result?.contents[0];
      expect(page?.mimeType).toBe(RESOURCE_MIME_TYPE);
      expect(page?.text).toBe(dashboardHtml);
      texts.push(page?.text ?? "");
    }
    expect(texts[0]).toBe(texts[1]);
  });

  it("DB-9. the sales-dashboard skill is shared, and every tool it drives exists and only reads", async () => {
    const uri = "skill://sales-dashboard/SKILL.md";
    for (const company of [c.karachi, c.lahore]) {
      const read = await mcpRequest<{ contents: Array<{ text?: string }> }>(company.admin.conn.token, "resources/read", { uri }, uri);
      expect(read.error, `${company.key} reads the skill`).toBeUndefined();
      expect(read.result?.contents[0]?.text).toBe(salesDashboardMd);
    }
    const res = await mcpRequest<{ tools: ListedTool[] }>(c.karachi.admin.conn.token, "tools/list", {});
    const byName = new Map((res.result?.tools ?? []).map((t) => [t.name, t]));
    const lines = salesDashboardMd.split("\n");
    const used = new Set<string>();
    for (const line of lines.filter((l) => !l.includes("Don't call"))) {
      for (const m of line.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)) if (byName.has(m[1]!)) used.add(m[1]!);
    }
    expect([...used]).toEqual(expect.arrayContaining([...DASHBOARD_TOOLS, "get_sales_summary", "list_orders", "open_order_form"]));
    for (const name of used) expect(byName.get(name)?.annotations?.readOnlyHint, `${name} is read-only`).toBe(true);
    for (const line of lines.filter((l) => l.includes("Don't call"))) {
      for (const m of line.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)) {
        if (byName.has(m[1]!)) expect(byName.get(m[1]!)?.annotations?.readOnlyHint, `${m[1]} in Don't call is a writer`).toBe(false);
      }
    }
  });
});

describe("period and forecast helpers (step 19)", () => {
  it("DB-8. named and custom periods, and the straight-line forecast", () => {
    expect(namedPeriod("last_quarter", "2026-12-19")).toMatchObject({
      from: "2026-07-01",
      to: "2026-09-30",
      previous: { from: "2026-04-01", to: "2026-06-30" },
    });
    expect(namedPeriod("this_month", "2026-01-15")).toMatchObject({
      from: "2026-01-01",
      to: "2026-01-31",
      previous: { from: "2025-12-01", to: "2025-12-31" },
    });
    expect(namedPeriod("last_month", "2026-03-31")).toMatchObject({ from: "2026-02-01", to: "2026-02-28" });
    expect(namedPeriod("this_year", "2026-12-19")).toMatchObject({ from: "2026-01-01", to: "2026-12-31", label: "2026" });
    expect(customPeriod("2026-10-01", "2026-11-30").previous).toMatchObject({ from: "2026-08-01", to: "2026-09-30" });

    expect(linearForecast([1, 2, 3], 2)).toEqual([4, 5]);
    expect(linearForecast([10, 0], 2)).toEqual([0, 0]); // a falling line stops at zero
    expect(linearForecast([], 3)).toEqual([0, 0, 0]);
    expect(linearForecast([7], 2)).toEqual([7, 7]);
  });
});
