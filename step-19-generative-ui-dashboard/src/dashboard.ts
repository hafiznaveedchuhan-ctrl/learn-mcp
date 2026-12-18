/**
 * Step 19: fills the dashboard's approved blocks (src/dashboard-schema.ts) with
 * ONE company's data. DASHBOARD.md has the design.
 *
 * Tenant rule, the same as src/sales.ts: every function that reads business
 * data takes a TenantDb (from forTenant in src/server.ts: one transaction with
 * the company from the verified token set for row-level security) and passes
 * db.orgId as $1. Nothing here takes a company id from the model or the widget.
 * The draft comes from the user's own Durable Object (src/user-state-client.ts),
 * read by the tool and passed in, so this file never names an object (R3).
 *
 * Totals are computed IN THE DATABASE and only totals and a few rows go to the
 * widget (book lesson 20.8: send what the screen needs).
 */
import { dashboardSchema, MAX_TABLE_ROWS, type Block, type Dashboard } from "./dashboard-schema";
import { QUERIES } from "./queries";
import { listOrders, salesSummary } from "./sales";
import type { TenantDb } from "./tenant";

// ---------------------------------------------------------------------------
// Periods: calendar periods in UTC, each with the period before it
// ---------------------------------------------------------------------------

export const NAMED_PERIODS = ["this_month", "last_month", "this_quarter", "last_quarter", "this_year", "last_year"] as const;
export type NamedPeriod = (typeof NAMED_PERIODS)[number];

export interface Range {
  from: string;
  to: string;
  label: string;
}

export interface Period extends Range {
  /** "last_quarter", or "custom" for a from/to range. */
  name: string;
  /** The period just before, of the same kind (or the same number of days for a custom range). */
  previous: Range;
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function iso(year: number, month0: number, day: number): string {
  // Date.UTC normalises month overflow (month0 = 12 is January next year, -1 is December before).
  return new Date(Date.UTC(year, month0, day)).toISOString().slice(0, 10);
}

/** First and last day of the months [month0, month0 + count) of `year`, with a label. */
function monthsRange(year: number, month0: number, count: number): Range {
  const from = iso(year, month0, 1);
  const to = iso(year, month0 + count, 0);
  const start = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  const startLabel = `${MONTH_NAMES[start.getUTCMonth()]} ${start.getUTCFullYear()}`;
  const endLabel = `${MONTH_NAMES[end.getUTCMonth()]} ${end.getUTCFullYear()}`;
  return { from, to, label: count === 1 ? startLabel : `${startLabel} to ${endLabel}` };
}

/** A named period relative to `today` (YYYY-MM-DD, UTC), with the period before it. */
export function namedPeriod(name: NamedPeriod, today: string): Period {
  const [y, m] = today.split("-").map(Number) as [number, number];
  const month0 = m - 1;
  const quarter0 = Math.floor(month0 / 3) * 3;
  let current: Range;
  let previous: Range;
  switch (name) {
    case "this_month":
      current = monthsRange(y, month0, 1);
      previous = monthsRange(y, month0 - 1, 1);
      break;
    case "last_month":
      current = monthsRange(y, month0 - 1, 1);
      previous = monthsRange(y, month0 - 2, 1);
      break;
    case "this_quarter":
      current = monthsRange(y, quarter0, 3);
      previous = monthsRange(y, quarter0 - 3, 3);
      break;
    case "last_quarter":
      current = monthsRange(y, quarter0 - 3, 3);
      previous = monthsRange(y, quarter0 - 6, 3);
      break;
    case "this_year":
      current = { ...monthsRange(y, 0, 12), label: String(y) };
      previous = { ...monthsRange(y - 1, 0, 12), label: String(y - 1) };
      break;
    case "last_year":
      current = { ...monthsRange(y - 1, 0, 12), label: String(y - 1) };
      previous = { ...monthsRange(y - 2, 0, 12), label: String(y - 2) };
      break;
  }
  return { name, ...current, previous };
}

const DAY_MS = 86_400_000;

/** A custom from/to range (inclusive), with the same number of days just before it. */
export function customPeriod(from: string, to: string): Period {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  const days = Math.round((end - start) / DAY_MS) + 1;
  const prevTo = new Date(start - DAY_MS).toISOString().slice(0, 10);
  const prevFrom = new Date(start - days * DAY_MS).toISOString().slice(0, 10);
  return {
    name: "custom",
    from,
    to,
    label: `${from} to ${to}`,
    previous: { from: prevFrom, to: prevTo, label: `${prevFrom} to ${prevTo}` },
  };
}

// ---------------------------------------------------------------------------
// Sections: each one becomes one or more approved blocks
// ---------------------------------------------------------------------------

export const SECTIONS = ["kpis", "trend", "top_products", "top_customers", "recent_orders", "draft", "imports"] as const;
export type Section = (typeof SECTIONS)[number];

/** What "how did we do?" shows when the model picks no sections. */
export const DEFAULT_SECTIONS: readonly Section[] = ["kpis", "trend", "top_products", "top_customers"];

/** The draft as the tool read it from the user's Durable Object (null: no draft). */
export interface DraftView {
  customer_email: string | null;
  lines: Array<{ product: string; quantity: number }>;
  updated_at: string;
}

interface Totals {
  orders: number;
  revenue: number;
}

async function totals(db: TenantDb, range: Range): Promise<Totals> {
  const rows = await db.query<{ orders: number; revenue: number }>(QUERIES.salesTotals, [db.orgId, range.from, range.to]);
  const row = rows[0];
  return { orders: Number(row?.orders ?? 0), revenue: Number(row?.revenue ?? 0) };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Revenue, orders and average order value, each against the period before. */
async function kpiBlocks(db: TenantDb, period: Period): Promise<Block[]> {
  const [now, before] = await Promise.all([totals(db, period), totals(db, period.previous)]);
  const avg = (t: Totals) => (t.orders > 0 ? round2(t.revenue / t.orders) : 0);
  const note = `vs ${period.previous.label}`;
  return [
    { type: "kpi", title: "Revenue", value: now.revenue, format: "money", previous: before.revenue, note },
    { type: "kpi", title: "Orders", value: now.orders, format: "count", previous: before.orders, note },
    {
      type: "kpi",
      title: "Average order value",
      value: avg(now),
      format: "money",
      previous: before.orders > 0 ? avg(before) : null,
      note,
    },
  ];
}

async function trendBlock(db: TenantDb, period: Period): Promise<Block> {
  const summary = await salesSummary(db, "month", period, 0);
  return {
    type: "chart",
    title: "Revenue by month",
    subtitle: period.label,
    layout: "months",
    format: "money",
    bars: summary.rows.map((r) => ({ label: String(r.month), value: Number(r.revenue ?? 0) })),
  };
}

async function topProductsBlock(db: TenantDb, period: Period): Promise<Block> {
  const summary = await salesSummary(db, "product", period, 5);
  return {
    type: "chart",
    title: "Top 5 products by revenue",
    subtitle: period.label,
    layout: "ranked",
    format: "money",
    bars: summary.rows.map((r) => ({ label: String(r.product), value: Number(r.revenue ?? 0) })),
  };
}

async function topCustomersBlock(db: TenantDb, period: Period): Promise<Block> {
  const summary = await salesSummary(db, "customer", period, 5);
  return {
    type: "table",
    title: "Top 5 customers by spend",
    subtitle: period.label,
    columns: [
      { key: "customer", label: "Customer", kind: "text" },
      { key: "city", label: "City", kind: "text" },
      { key: "orders", label: "Orders", kind: "count" },
      { key: "spend", label: "Spend", kind: "money" },
    ],
    rows: summary.rows.map((r) => ({ customer: r.customer ?? null, city: r.city ?? null, orders: r.orders ?? null, spend: r.spend ?? null })),
    empty: "No customers bought anything in this period.",
  };
}

async function recentOrdersBlock(db: TenantDb, period: Period): Promise<Block> {
  const page = await listOrders(db, { from: period.from, to: period.to }, 5);
  return {
    type: "table",
    title: "Latest 5 orders",
    subtitle: period.label,
    columns: [
      { key: "order_number", label: "Order", kind: "text" },
      { key: "order_date", label: "Date", kind: "date" },
      { key: "customer", label: "Customer", kind: "text" },
      { key: "total", label: "Total", kind: "money" },
    ],
    rows: page.orders.map((o) => ({
      order_number: o.order_number ?? null,
      order_date: o.order_date ?? null,
      customer: o.customer ?? null,
      total: o.total ?? null,
    })),
    empty: "No orders in this period.",
  };
}

/** The caller's own recent imports (Neon, step 12), newest first. */
async function importsBlock(db: TenantDb, userId: string): Promise<Block> {
  const rows = await db.query<{ started: string; total_rows: number; rows_done: number; rows_failed: number; status: string }>(
    QUERIES.recentImports,
    [db.orgId, userId, 5],
  );
  return {
    type: "table",
    title: "My recent imports",
    columns: [
      { key: "started", label: "Started (UTC)", kind: "text" },
      { key: "status", label: "Status", kind: "text" },
      { key: "total_rows", label: "Rows", kind: "count" },
      { key: "rows_done", label: "Done", kind: "count" },
      { key: "rows_failed", label: "Failed", kind: "count" },
    ],
    rows: rows.map((r) => {
      const settled = Number(r.rows_done) + Number(r.rows_failed);
      const status = r.status === "refused" ? "refused" : settled >= Number(r.total_rows) ? "finished" : "running";
      return {
        started: String(r.started),
        status,
        total_rows: Number(r.total_rows),
        rows_done: Number(r.rows_done),
        rows_failed: Number(r.rows_failed),
      };
    }),
    empty: "You have no imports yet.",
  };
}

/** The user's draft order from their Durable Object (step 11), or a note that there is none. */
export function draftBlocks(draft: DraftView | null): Block[] {
  if (draft === null || draft.lines.length === 0) {
    return [{ type: "text", text: "Draft order: you have no draft order right now." }];
  }
  const units = draft.lines.reduce((sum, l) => sum + l.quantity, 0);
  return [
    {
      type: "table",
      title: "My draft order",
      subtitle: `customer ${draft.customer_email ?? "not chosen yet"} · last changed ${draft.updated_at.slice(0, 16).replace("T", " ")} UTC`,
      columns: [
        { key: "product", label: "Product", kind: "text" },
        { key: "quantity", label: "Quantity", kind: "count" },
      ],
      rows: draft.lines.slice(0, MAX_TABLE_ROWS).map((l) => ({ product: l.product, quantity: l.quantity })),
    },
    { type: "kpi", title: "Draft: units", value: units, format: "count", previous: null, note: `${draft.lines.length} line(s), not ordered yet` },
  ];
}

/** Which sections read business data from Neon (draft comes from the Durable Object). */
export function needsDatabase(sections: readonly Section[]): boolean {
  return sections.some((s) => s !== "draft");
}

/** Every Neon-backed section, in the order the model asked for. */
export async function salesSectionBlocks(db: TenantDb, userId: string, period: Period, sections: readonly Section[]): Promise<Map<Section, Block[]>> {
  const out = new Map<Section, Block[]>();
  for (const section of sections) {
    switch (section) {
      case "kpis":
        out.set(section, await kpiBlocks(db, period));
        break;
      case "trend":
        out.set(section, [await trendBlock(db, period)]);
        break;
      case "top_products":
        out.set(section, [await topProductsBlock(db, period)]);
        break;
      case "top_customers":
        out.set(section, [await topCustomersBlock(db, period)]);
        break;
      case "recent_orders":
        out.set(section, [await recentOrdersBlock(db, period)]);
        break;
      case "imports":
        out.set(section, [await importsBlock(db, userId)]);
        break;
      case "draft":
        break; // filled by the tool from the Durable Object
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// compare_periods
// ---------------------------------------------------------------------------

/** Revenue, orders and average order value of `a`, each against `b`. */
export async function comparisonBlocks(db: TenantDb, a: Range, b: Range): Promise<Block[]> {
  const [ta, tb] = await Promise.all([totals(db, a), totals(db, b)]);
  const avg = (t: Totals) => (t.orders > 0 ? round2(t.revenue / t.orders) : 0);
  const note = `vs ${b.label}`;
  return [
    { type: "kpi", title: `Revenue, ${a.label}`, value: ta.revenue, format: "money", previous: tb.revenue, note },
    { type: "kpi", title: `Orders, ${a.label}`, value: ta.orders, format: "count", previous: tb.orders, note },
    { type: "kpi", title: `Average order, ${a.label}`, value: avg(ta), format: "money", previous: tb.orders > 0 ? avg(tb) : null, note },
    {
      type: "table",
      title: "Side by side",
      columns: [
        { key: "period", label: "Period", kind: "text" },
        { key: "orders", label: "Orders", kind: "count" },
        { key: "revenue", label: "Revenue", kind: "money" },
        { key: "average", label: "Average order", kind: "money" },
      ],
      rows: [
        { period: a.label, orders: ta.orders, revenue: ta.revenue, average: avg(ta) },
        { period: b.label, orders: tb.orders, revenue: tb.revenue, average: avg(tb) },
      ],
    },
  ];
}

// ---------------------------------------------------------------------------
// get_sales_forecast: a simple, explained estimate
// ---------------------------------------------------------------------------

/** Months of history the trend line is fitted to. */
export const FORECAST_HISTORY_MONTHS = 6;

/**
 * Least-squares straight line through the monthly revenue values, extended
 * `ahead` months. Negative estimates become 0 (sales can't be negative).
 * Exported so a test can check it with numbers worked out by hand.
 */
export function linearForecast(values: number[], ahead: number): number[] {
  const n = values.length;
  if (n === 0) return Array.from({ length: ahead }, () => 0);
  if (n === 1) return Array.from({ length: ahead }, () => round2(Math.max(0, values[0]!)));
  const xs = values.map((_, i) => i);
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = values.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i]! - meanX) * (values[i]! - meanY);
    den += (xs[i]! - meanX) ** 2;
  }
  const slope = den === 0 ? 0 : num / den;
  const intercept = meanY - slope * meanX;
  return Array.from({ length: ahead }, (_, k) => round2(Math.max(0, intercept + slope * (n + k))));
}

/** "2026-11" plus k months, as "YYYY-MM". */
function addMonths(month: string, k: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return iso(y, m - 1 + k, 1).slice(0, 7);
}

export interface ForecastResult {
  blocks: Block[];
  history: Range;
  /** Months of history that had sales (fewer than FORECAST_HISTORY_MONTHS means a weaker estimate). */
  monthsWithSales: number;
  forecastTotal: number;
}

/**
 * The last FORECAST_HISTORY_MONTHS FULL calendar months before `today` (UTC),
 * then `ahead` months of estimates. Months with no sales count as 0.
 */
export async function forecastBlocks(db: TenantDb, today: string, ahead: number): Promise<ForecastResult> {
  const thisMonth = today.slice(0, 7);
  const firstMonth = addMonths(thisMonth, -FORECAST_HISTORY_MONTHS);
  const lastMonth = addMonths(thisMonth, -1);
  const history: Range = {
    from: `${firstMonth}-01`,
    to: iso(Number(lastMonth.slice(0, 4)), Number(lastMonth.slice(5, 7)), 0),
    label: `${firstMonth} to ${lastMonth}`,
  };
  const summary = await salesSummary(db, "month", history, 0);
  const byMonth = new Map(summary.rows.map((r) => [String(r.month), Number(r.revenue ?? 0)]));
  const months = Array.from({ length: FORECAST_HISTORY_MONTHS }, (_, i) => addMonths(firstMonth, i));
  const actual = months.map((mo) => byMonth.get(mo) ?? 0);
  const estimates = linearForecast(actual, ahead);
  const forecastTotal = round2(estimates.reduce((a, b) => a + b, 0));
  const lastAhead = round2(actual.slice(-ahead).reduce((a, b) => a + b, 0));
  const monthsWithSales = actual.filter((v) => v > 0).length;
  const blocks: Block[] = [
    {
      type: "kpi",
      title: `Forecast revenue, next ${ahead} month(s) (estimate)`,
      value: forecastTotal,
      format: "money",
      previous: lastAhead,
      note: `vs the last ${ahead} full month(s)`,
    },
    {
      type: "chart",
      title: "Revenue by month: actual, then forecast",
      subtitle: `${months[0]} to ${addMonths(thisMonth, ahead - 1)}`,
      layout: "months",
      format: "money",
      bars: [
        ...months.map((mo, i) => ({ label: mo, value: actual[i]! })),
        ...estimates.map((v, k) => ({ label: addMonths(thisMonth, k), value: v, estimate: true })),
      ],
    },
    {
      type: "text",
      text:
        `How this estimate is made: a straight trend line fitted to the last ${FORECAST_HISTORY_MONTHS} full months ` +
        `(${history.label}) of this company's revenue, extended ${ahead} month(s). It is not a promise: it ignores ` +
        `seasons, new customers and price changes.` +
        (monthsWithSales < 3 ? ` Only ${monthsWithSales} of those months had sales, so treat it as a rough guess.` : ""),
    },
  ];
  return { blocks, history, monthsWithSales, forecastTotal };
}

// ---------------------------------------------------------------------------
// The result every dashboard tool returns
// ---------------------------------------------------------------------------

/**
 * Builds the dashboard and CHECKS it against the approved-parts schema before
 * it leaves the server. A block that doesn't match makes this throw, and the
 * tool turns that into a clear error instead of sending an unapproved shape.
 */
export function makeDashboard(input: Dashboard): Dashboard {
  return dashboardSchema.parse(input);
}
