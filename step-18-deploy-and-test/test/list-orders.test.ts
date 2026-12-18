/**
 * Step 06, Phase B: list_orders (filters, cursor pagination) and
 * get_sales_summary, end to end through /mcp with real OAuth tokens, as the
 * connector role behind Hyperdrive.
 *
 * Data: test/sales-fixtures.ts, worked out by hand:
 *   K-0001 2026-09-10 Alpha Shop : Rice 2 x 100 + Tea 1 x 50  = 250  (2 lines)
 *   K-0002 2026-10-05 Beta Store : Rice 1 x 100               = 100  (1 line)
 *   K-0003 2026-10-20 Alpha Shop : Tea  3 x 60                = 180  (1 line)
 *   K-0004 2026-11-15 Gamma Mart : Rice 5 x 100 + Tea 2 x 60  = 620  (2 lines)
 */
import { beforeAll, describe, expect, it } from "vitest";
import { callTool, type ToolResult } from "./mcp-client";
import { connectNewUser, type Connection } from "./oauth";
import { insertKnownCompany } from "./sales-fixtures";

interface OrderRow {
  order_number: string;
  order_date: string;
  customer: string;
  city: string;
  lines: number;
  total: number;
}
interface Page {
  orders: OrderRow[];
  page: { count: number; page_total: number };
  next_cursor: string | null;
}

let known: Connection;

beforeAll(async () => {
  known = await connectNewUser("List Orders");
  await insertKnownCompany(known.orgId);
});

async function page(token: string, args: Record<string, unknown>): Promise<Page> {
  const res = await callTool(token, "list_orders", args);
  expect(res.result?.isError, JSON.stringify(res.result)).not.toBe(true);
  return res.result!.structuredContent as unknown as Page;
}

/** Follows next_cursor to the end, returning every order number in order. */
async function walk(token: string, args: Record<string, unknown>): Promise<string[]> {
  const seen: string[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 10; i++) {
    const p = await page(token, cursor ? { ...args, cursor } : args);
    seen.push(...p.orders.map((o) => o.order_number));
    if (!p.next_cursor) return seen;
    cursor = p.next_cursor;
  }
  throw new Error("cursor never ended");
}

function isRefused(res: { result?: ToolResult; error?: unknown }): boolean {
  return res.result?.isError === true || res.error !== undefined;
}

describe("list_orders", () => {
  it("returns the newest orders first, with the hand-worked totals and no internal ids", async () => {
    const p = await page(known.token, {});
    expect(p.orders).toEqual([
      { order_number: "K-0004", order_date: "2026-11-15", customer: "«Gamma Mart»", city: "«Lahore»", lines: 2, total: 620 },
      { order_number: "K-0003", order_date: "2026-10-20", customer: "«Alpha Shop»", city: "«Lahore»", lines: 1, total: 180 },
      { order_number: "K-0002", order_date: "2026-10-05", customer: "«Beta Store»", city: "«Karachi»", lines: 1, total: 100 },
      { order_number: "K-0001", order_date: "2026-09-10", customer: "«Alpha Shop»", city: "«Lahore»", lines: 2, total: 250 },
    ]);
    expect(p.page).toEqual({ count: 4, page_total: 1150 });
    expect(p.next_cursor).toBeNull();
  });

  it("pages one order at a time with no repeats and no gaps, and the cursor ends with null", async () => {
    expect(await walk(known.token, { limit: 1 })).toEqual(["K-0004", "K-0003", "K-0002", "K-0001"]);
    expect(await walk(known.token, { limit: 3 })).toEqual(["K-0004", "K-0003", "K-0002", "K-0001"]);
  });

  it("filters by date range, customer and product (and pages within a filter)", async () => {
    expect(await walk(known.token, { from: "2026-10-01", to: "2026-10-31" })).toEqual(["K-0003", "K-0002"]);
    expect(await walk(known.token, { from: "2026-10-20" })).toEqual(["K-0004", "K-0003"]);
    expect(await walk(known.token, { customer: "ALPHA", limit: 1 })).toEqual(["K-0003", "K-0001"]);
    expect(await walk(known.token, { product: "tea" })).toEqual(["K-0004", "K-0003", "K-0001"]);
    expect(await walk(known.token, { product: "rice", from: "2026-10-01", limit: 1 })).toEqual(["K-0004", "K-0002"]);
  });

  it("treats % and _ in a filter as plain text, not wildcards", async () => {
    const p = await page(known.token, { customer: "%" });
    expect(p.orders).toEqual([]);
    expect(p.next_cursor).toBeNull();
  });

  it("refuses a cursor reused with different filters, and a garbled cursor", async () => {
    const first = await page(known.token, { customer: "alpha", limit: 1 });
    expect(first.next_cursor).not.toBeNull();

    const otherFilters = await callTool(known.token, "list_orders", { limit: 1, cursor: first.next_cursor });
    expect(otherFilters.result?.isError).toBe(true);
    expect(otherFilters.result?.content[0]?.text).toContain("different filters");

    const garbled = await callTool(known.token, "list_orders", { cursor: "not-a-real-cursor" });
    expect(garbled.result?.isError).toBe(true);
    expect(garbled.result?.content[0]?.text).toContain("without cursor");
  });

  it("refuses bad input: limit 26, to before from, an impossible date", async () => {
    expect(isRefused(await callTool(known.token, "list_orders", { limit: 26 }))).toBe(true);
    expect(isRefused(await callTool(known.token, "list_orders", { limit: 0 }))).toBe(true);
    expect(isRefused(await callTool(known.token, "list_orders", { from: "2026-13-01" }))).toBe(true);
    const backwards = await callTool(known.token, "list_orders", { from: "2026-11-01", to: "2026-10-01" });
    expect(backwards.result?.isError).toBe(true);
    expect(backwards.result?.content[0]?.text).toContain("is before from");
  });
});

describe("get_sales_summary", () => {
  async function summary(args: Record<string, unknown>) {
    const res = await callTool(known.token, "get_sales_summary", args);
    expect(res.result?.isError, JSON.stringify(res.result)).not.toBe(true);
    return res.result!.structuredContent as { by: string; rows: unknown[]; totals: { orders: number; revenue: number } };
  }

  it("by month: 250, 280, 620, total 1150 over 4 orders", async () => {
    expect(await summary({ by: "month" })).toEqual({
      by: "month",
      rows: [
        { month: "2026-09", orders: 1, revenue: 250 },
        { month: "2026-10", orders: 2, revenue: 280 },
        { month: "2026-11", orders: 1, revenue: 620 },
      ],
      totals: { orders: 4, revenue: 1150 },
    });
  });

  it("by product and by customer, with the limit", async () => {
    expect((await summary({ by: "product" })).rows).toEqual([
      { product: "«Rice»", units: 8, revenue: 800 },
      { product: "«Tea»", units: 6, revenue: 350 },
    ]);
    expect((await summary({ by: "customer", limit: 2 })).rows).toEqual([
      { customer: "«Gamma Mart»", city: "«Lahore»", orders: 1, spend: 620 },
      { customer: "«Alpha Shop»", city: "«Lahore»", orders: 2, spend: 430 },
    ]);
  });

  it("a date range narrows both the rows and the totals (October only = 280)", async () => {
    expect(await summary({ by: "month", from: "2026-10-01", to: "2026-10-31" })).toEqual({
      by: "month",
      rows: [{ month: "2026-10", orders: 2, revenue: 280 }],
      totals: { orders: 2, revenue: 280 },
    });
    // Alpha Shop's October spend is only K-0003 (180), not 430.
    expect((await summary({ by: "customer", from: "2026-10-01", to: "2026-10-31" })).rows).toEqual([
      { customer: "«Alpha Shop»", city: "«Lahore»", orders: 1, spend: 180 },
      { customer: "«Beta Store»", city: "«Karachi»", orders: 1, spend: 100 },
    ]);
  });

  it("refuses a limit with by = month, an unknown grouping and a backwards range", async () => {
    const monthLimit = await callTool(known.token, "get_sales_summary", { by: "month", limit: 3 });
    expect(monthLimit.result?.isError).toBe(true);
    expect(isRefused(await callTool(known.token, "get_sales_summary", { by: "city" }))).toBe(true);
    expect(isRefused(await callTool(known.token, "get_sales_summary", { by: "month", from: "2026-11-01", to: "2026-01-01" }))).toBe(true);
  });
});

describe("tenant isolation for the new tools", () => {
  it("cross-company: Ben sees none of Rosa's orders or totals, even with Rosa's cursor", async () => {
    const rosa = await connectNewUser("Rosa Pages");
    const ben = await connectNewUser("Ben Pages");
    // Rosa's quantities x3, so her totals differ: her revenue is 3450.
    await insertKnownCompany(rosa.orgId, "RosaOnly", 3);
    await insertKnownCompany(ben.orgId, "BenOnly", 1);

    const benPages = JSON.stringify(await walk(ben.token, { limit: 1 }));
    const benFirst = JSON.stringify(await page(ben.token, {}));
    const benSummaries = JSON.stringify(
      await Promise.all(["month", "product", "customer"].map((by) => callTool(ben.token, "get_sales_summary", { by }))),
    );
    for (const text of [benFirst, benSummaries]) {
      expect(text).not.toContain("RosaOnly");
      expect(text).not.toContain("3450");
    }
    expect(benFirst).toContain("BenOnly");
    expect(benPages).toBe(JSON.stringify(["K-0004", "K-0003", "K-0002", "K-0001"]));

    // A cursor from Rosa's search, used by Ben: it only moves Ben's own position.
    const rosaFirst = await page(rosa.token, { limit: 1 });
    expect(JSON.stringify(rosaFirst)).toContain("RosaOnly"); // control: Rosa does see her rows
    const benWithRosasCursor = await page(ben.token, { limit: 2, cursor: rosaFirst.next_cursor });
    expect(JSON.stringify(benWithRosasCursor)).not.toContain("RosaOnly");
    expect(JSON.stringify(benWithRosasCursor)).toContain("BenOnly");
  }, 120_000);
});
