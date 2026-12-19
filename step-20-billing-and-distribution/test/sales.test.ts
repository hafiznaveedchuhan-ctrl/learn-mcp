/**
 * Step 05, Phase D: the three read-only sales tools, called end to end through
 * /mcp with tokens from the REAL OAuth flow, against the test database
 * (stockroom_test). Each user signs up with their own personal company; test
 * data is inserted for that company only.
 */
import { beforeAll, describe, expect, it } from "vitest";
// Step 06: seeding and the cross-check query are the owner's work; the tools under test use the connector.
import { withOwnerDb as withDb, withOwnerTenant } from "./owner-db";
import { seedCompany } from "../scripts/seed.ts";
import { callTool, mcpRequest, type ToolResult } from "./mcp-client";
import { MCP_URL, connectNewUser, decodeJwt, signWithServerKeys, type Connection } from "./oauth";
import { insertKnownCompany } from "./sales-fixtures";

const QUESTIONS: Array<[string, Record<string, unknown>, unknown[]]> = [
  // [question, extra arguments, expected rows: worked out by hand in test/sales-fixtures.ts]
  [
    "monthly_revenue",
    {},
    [
      { month: "2026-09", orders: 1, revenue: 250 },
      { month: "2026-10", orders: 2, revenue: 280 },
      { month: "2026-11", orders: 1, revenue: 620 },
    ],
  ],
  [
    "top_products",
    {},
    [
      { product: "«Rice»", units: 8, revenue: 800 },
      { product: "«Tea»", units: 6, revenue: 350 },
    ],
  ],
  [
    "best_customers",
    { limit: 2 },
    [
      { customer: "«Gamma Mart»", city: "«Lahore»", orders: 1, spend: 620 },
      { customer: "«Alpha Shop»", city: "«Lahore»", orders: 2, spend: 430 },
    ],
  ],
  [
    "revenue_by_category",
    {},
    [
      { category: "«Grocery»", units: 8, revenue: 800 },
      { category: "«Beverages»", units: 6, revenue: 350 },
    ],
  ],
  [
    "customers_by_city",
    {},
    [
      { city: "«Lahore»", customers: 2 },
      { city: "«Karachi»", customers: 1 },
    ],
  ],
  // The hand-worked total: 200 + 50 + 100 + 180 + 500 + 120 = 1150 over 4 orders.
  ["average_order_value", {}, [{ orders: 4, revenue: 1150, average_order_value: 287.5 }]],
  ["month_summary", { month: "2026-10" }, [{ month: "2026-10", orders: 2, customers: 2, revenue: 280 }]],
  [
    "top_products_in_month",
    { month: "2026-11" },
    [
      { product: "«Rice»", units: 5, revenue: 500 },
      { product: "«Tea»", units: 2, revenue: 120 },
    ],
  ],
  [
    "customers_without_recent_orders",
    {},
    [{ customer: "«Beta Store»", city: "«Karachi»", last_order: "2026-10-05", days_before_latest_order: 41 }],
  ],
  ["price_history", {}, [{ product: "«Tea»", current_price: 60, sold_at: "50.00, 60.00" }]],
];

let known: Connection;

beforeAll(async () => {
  known = await connectNewUser("Known Data");
  await insertKnownCompany(known.orgId);
});

describe("tools/list", () => {
  it("lists exactly the twenty-eight tools; only the thirteen writers are not read-only, and none takes SQL, a company or a user", async () => {
    const res = await mcpRequest<{
      tools: Array<{ name: string; annotations?: { readOnlyHint?: boolean }; inputSchema: { properties?: Record<string, unknown> } }>;
    }>(known.token, "tools/list", {});
    const tools = res.result?.tools ?? [];
    expect(tools.map((t) => t.name).sort()).toEqual([
      "add_policy_document", // step 08, Phase E
      "add_to_draft", // step 11 (Durable Object writer)
      "answer_business_question",
      "approve_report", // step 13 (admin-only writer, Workflow event)
      "bulk_import_orders", // step 12 (admin-only writer, queue producer)
      "clear_draft", // step 11 (Durable Object writer)
      "compare_designs",
      "compare_periods", // step 19 (read-only, the dashboard)
      "create_order",
      "describe_schema",
      "find_products", // step 08, Phase D
      "generate_sales_report", // step 14 (writer, starts a Workflow; answers with a task)
      "get_company_settings", // step 07, Phase E
      "get_import_status", // step 12 (read-only)
      "get_my_plan", // step 20 (read-only, plan and usage)
      "get_report_status", // step 13 (read-only)
      "get_sales_forecast", // step 19 (read-only, the dashboard)
      "get_sales_summary",
      "invite_member", // step 07, Phase E
      "list_company_members",
      "list_my_companies", // step 07, Phase E
      "list_orders",
      "list_recent_events", // step 15 (read-only, the Events fallback)
      "open_order_form", // step 09, Phase E (read-only)
      "remove_member", // step 07, Phase E
      "search_sales_policy", // step 08, Phase D
      "show_sales_dashboard", // step 19 (read-only, the dashboard)
      "start_sales_report", // step 13 (writer, starts a Workflow)
      "submit_draft", // step 11 (writer)
      "update_company_playbook", // step 10, Phase D (admin-only writer)
      "update_company_settings", // step 07, Phase E
      "upgrade_plan", // step 20 (admin-only, opens Stripe Checkout)
      "view_draft", // step 11 (read-only)
    ]);
    const writers = ["create_order", "update_company_settings", "invite_member", "remove_member", "add_policy_document", "update_company_playbook", "add_to_draft", "clear_draft", "submit_draft", "bulk_import_orders", "start_sales_report", "approve_report", "generate_sales_report", "upgrade_plan"];
    const forbidden = ["sql", "query", "orgId", "org_id", "userId", "user_id", "companyId", "organizationId"];
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(!writers.includes(tool.name));
      expect(Object.keys(tool.inputSchema.properties ?? {}).filter((k) => forbidden.includes(k)), tool.name).toEqual([]);
    }
  });
});

describe("describe_schema", () => {
  it("returns the six tables with keys that include org_id, and no row data at all", async () => {
    const res = await callTool(known.token, "describe_schema");
    expect(res.result?.isError).not.toBe(true);
    const tables = res.result?.structuredContent?.tables as Array<{
      table: string;
      columns: Array<{ name: string }>;
      constraints: Array<{ type: string; definition: string }>;
    }>;
    expect(tables.map((t) => t.table)).toEqual([
      "public.categories",
      "public.products",
      "public.customers",
      "public.orders",
      "public.order_items",
      "staging.flat_sales",
    ]);
    for (const t of tables.filter((x) => x.table.startsWith("public."))) {
      const keys = t.constraints.filter((c) => c.type === "primary_key" || c.type === "foreign_key");
      expect(keys.length, t.table).toBeGreaterThan(0);
      for (const key of keys) expect(key.definition, t.table).toMatch(/\(org_id, /);
    }
    // Structure only: none of this company's names or totals appear.
    const everything = JSON.stringify(res.result);
    for (const data of ["Alpha Shop", "Gamma Mart", "Rice", "1150", "Lahore"]) expect(everything).not.toContain(data);
  });
});

describe("answer_business_question: each question returns the hand-worked numbers", () => {
  it.each(QUESTIONS)("%s", async (question, extra, expected) => {
    const res = await callTool(known.token, "answer_business_question", { question, ...extra });
    expect(res.result?.isError, JSON.stringify(res.result)).not.toBe(true);
    expect(res.result?.structuredContent).toEqual({ question, rowCount: expected.length, rows: expected });
    expect(res.result?.content[0]?.text).toContain(question);
  });

  it("refuses bad input with errors the model can act on", async () => {
    const badMonth = await callTool(known.token, "answer_business_question", { question: "month_summary", month: "2026-13" });
    expect(badMonth.result?.isError === true || badMonth.error !== undefined).toBe(true);

    const noMonth = await callTool(known.token, "answer_business_question", { question: "month_summary" });
    expect(noMonth.result?.isError).toBe(true);
    expect(noMonth.result?.content[0]?.text).toContain("needs a month");

    const sqlAttempt = await callTool(known.token, "answer_business_question", { question: "SELECT * FROM customers" });
    expect(sqlAttempt.result?.isError === true || sqlAttempt.error !== undefined).toBe(true);
  });
});

describe("compare_designs on a copy of the demo data", () => {
  let seeded: Connection;

  beforeAll(async () => {
    seeded = await connectNewUser("Seeded Demo");
    await withDb((c) => seedCompany(c, seeded.orgId));
  });

  it("customer_cities: Ayesha has two cities in the flat table but one (Islamabad) in customers", async () => {
    const res = await callTool(seeded.token, "compare_designs", { comparison: "customer_cities" });
    expect(res.result?.isError).not.toBe(true);
    const sc = res.result?.structuredContent as {
      flat: Array<{ customer: string; cities: string; city_count: number; rows: number }>;
      normalized: Array<{ customer: string; city: string }>;
      findings: string[];
    };
    expect(sc.flat.find((r) => r.customer === "«Ayesha General Store»")).toMatchObject({
      cities: "«Islamabad, Lahore»",
      city_count: 2,
      rows: 24,
    });
    expect(sc.normalized.find((r) => r.customer === "«Ayesha General Store»")?.city).toBe("«Islamabad»");
    expect(sc.findings).toHaveLength(1);
    expect(sc.findings[0]).toContain("«Ayesha General Store» has 2 different cities");
    expect(sc.findings[0]).toContain("ONE city for this customer: «Islamabad»");
  });

  it("total_revenue: the flat table skips the 3 list rows, so its total is lower than order_items'", async () => {
    const res = await callTool(seeded.token, "compare_designs", { comparison: "total_revenue" });
    const sc = res.result?.structuredContent as {
      flat: Array<{ rows: number; list_rows_skipped: number; revenue: number }>;
      normalized: Array<{ order_lines: number; revenue: number }>;
    };
    const { rows } = await withOwnerTenant(seeded.orgId, (c) =>
      c.query<{ total: number }>(
        "SELECT round(sum(quantity * unit_price), 2)::float8 AS total FROM public.order_items WHERE org_id = $1",
        [seeded.orgId],
      ),
    );
    expect(sc.flat[0]).toMatchObject({ rows: 196, list_rows_skipped: 3 });
    expect(sc.normalized[0]).toEqual({ order_lines: 200, revenue: rows[0]!.total });
    expect(sc.flat[0]!.revenue).toBeLessThan(sc.normalized[0]!.revenue);
  });

  it("product_prices: Cooking Oil was typed with 2300.00 and 2450.00; the catalog keeps 2450", async () => {
    const res = await callTool(seeded.token, "compare_designs", { comparison: "product_prices" });
    const sc = res.result?.structuredContent as {
      flat: Array<{ product: string; prices_typed: string; price_count: number }>;
      normalized: Array<{ product: string; current_price: number; sold_at: string }>;
      findings: string[];
    };
    expect(sc.flat.find((r) => r.product === "«Cooking Oil 5L»")).toMatchObject({
      prices_typed: "2300.00, 2450.00",
      price_count: 2,
    });
    expect(sc.normalized.find((r) => r.product === "«Cooking Oil 5L»")).toEqual({
      product: "«Cooking Oil 5L»",
      current_price: 2450,
      sold_at: "2300.00, 2450.00",
    });
    expect(sc.findings.join(" ")).toContain("«Cooking Oil 5L» was typed with 2 prices");
  });
});

describe("tenant isolation", () => {
  it("cross-company: Ben's token sees none of Rosa's rows in describe_schema/answer_business_question/compare_designs", async () => {
    const rosa = await connectNewUser("Rosa");
    const ben = await connectNewUser("Ben");
    expect(rosa.orgId).not.toBe(ben.orgId);
    // Distinct names, and Rosa's quantities x3 so her totals differ (her average_order_value revenue is 3450).
    await insertKnownCompany(rosa.orgId, "RosaOnly", 3);
    await insertKnownCompany(ben.orgId, "BenOnly", 1);

    /** Every call a model could make with this token: describe_schema, all 10 questions, all 3 comparisons. */
    async function everything(token: string): Promise<ToolResult[]> {
      const results: ToolResult[] = [];
      results.push((await callTool(token, "describe_schema")).result!);
      for (const [question, extra] of QUESTIONS) {
        results.push((await callTool(token, "answer_business_question", { question, ...extra })).result!);
      }
      for (const comparison of ["customer_cities", "total_revenue", "product_prices"]) {
        results.push((await callTool(token, "compare_designs", { comparison })).result!);
      }
      return results;
    }

    const benResults = await everything(ben.token);
    expect(benResults.filter((r) => r.isError)).toEqual([]);
    const benText = JSON.stringify(benResults);
    expect(benText).toContain("BenOnly"); // Ben does see his own rows
    for (const rosaData of ["RosaOnly", "rosaonly", "3450"]) expect(benText).not.toContain(rosaData);

    // Control: with HER token, Rosa does see her rows (so the check above can't pass on empty results).
    const rosaText = JSON.stringify(await everything(rosa.token));
    expect(rosaText).toContain("RosaOnly");
    expect(rosaText).toContain("3450");
    expect(rosaText).not.toContain("BenOnly");
    // 2 sign-ups + 28 tool calls, each opening its own Neon connection: more than the default.
    // Phase D: each call is also a forTenant transaction (3 more round trips), about 3.5 s
    // per call from this machine, so 120 s was no longer enough (measured: timed out at 120 s).
  }, 240_000);

  it("a user who is not a member of the token's company gets 403 and no tool result", async () => {
    const outsider = await connectNewUser("Outsider");
    const claims = decodeJwt(outsider.token);
    const otherCompany = await signWithServerKeys({
      sub: outsider.userId,
      org_id: known.orgId, // a real company the outsider is not a member of
      azp: claims.azp,
      aud: MCP_URL,
    });
    const res = await callTool(otherCompany, "answer_business_question", { question: "monthly_revenue" });
    expect(res.status).toBe(403);
    expect(res.result).toBeUndefined();
  });
});
