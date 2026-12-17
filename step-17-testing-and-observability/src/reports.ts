/**
 * Step 13: year-end sales reports, built by a Cloudflare Workflow.
 *
 *   start_sales_report (src/server.ts)   records the run in Neon (0015) and starts
 *     one SalesReportWorkflow instance with the same id; answers at once.
 *   SalesReportWorkflow (src/report-workflow.ts)  reads the year in pages, saves
 *     the summary, waits for an admin's approval, re-checks rights, publishes.
 *   get_report_status / approve_report (src/server.ts)  read the run from Neon
 *     and send the approval event.
 *
 * Step 14: generate_sales_report starts the SAME Workflow for any month range
 * (at most MAX_REPORT_MONTHS) and exposes the run as an MCP task (src/tasks.ts).
 * A report over CONFIRM_ABOVE_MONTHS first waits for the user's confirmation
 * (task status input_required, answered with tasks/update).
 *
 * This file holds what both sides share: the Workflow's params and event
 * schemas, the page math (pure, so deterministic on every replay) and the small
 * database helpers. Every helper runs inside forTenant().
 */
import { z } from "zod";
import { QUERIES } from "./queries";
import type { TenantDb } from "./tenant";
import { traceIdSchema } from "./tracing";

/** The Workflow's name in cloudflare.config.ts. The step number keeps later steps apart. */
export const REPORT_WORKFLOW_NAME = "learn-mcp-step-17-sales-report";
/** The approval event's type: approve_report sends it, step.waitForEvent waits for it. */
export const APPROVAL_EVENT = "report-approval";
/** How long a finished report waits for approval before the run ends as expired. */
export const APPROVAL_TIMEOUT = "7 days";
/** Orders per page step: small step results, and a page is one short transaction. */
export const REPORT_PAGE_ORDERS = 50;
/** A safety stop: 400 pages x 50 = 20,000 orders, far more than a year of demo data. */
export const MAX_REPORT_PAGES = 400;
/** How many products and customers the summary keeps. */
export const TOP_N = 10;

/** Step 14: the longest period one report may cover (0016 checks it too). */
export const MAX_REPORT_MONTHS = 36;
/** Step 14: a report over this many months waits for the user's confirmation first. */
export const CONFIRM_ABOVE_MONTHS = 12;
/** Step 14: the confirmation event's type: tasks/update sends it, step.waitForEvent waits for it. */
export const CONFIRMATION_EVENT = "report-confirmation";
/** Step 14: how long a large report waits for confirmation before it is cancelled. */
export const CONFIRMATION_TIMEOUT = "1 day";

/** A month as YYYY-MM, for example 2026-03. */
export const monthSchema = z
  .string()
  .regex(/^(20\d\d|2100)-(0[1-9]|1[0-2])$/, "use a month like 2026-03 (YYYY-MM)");

const envelopeSchema = z.strictObject({
  orgId: z.string().min(1).max(64),
  userId: z.string().min(1).max(64),
  requestId: z.string().min(1).max(64),
});

/**
 * The Workflow's params: the tenant envelope from the verified request, and the
 * months to cover (both inclusive). Step 14 (v2): any month range; `preconfirmed`
 * is true when the user already confirmed a large report in the tool call
 * (confirm_large_report, the fallback for clients without Tasks or elicitation)
 * or the report is short enough to need no confirmation.
 */
export const reportParamsSchema = z.strictObject({
  v: z.literal(2),
  envelope: envelopeSchema,
  // Step 17: the starting request's trace id (src/tracing.ts). Optional, so
  // runs started before step 17 still parse.
  traceId: traceIdSchema.optional(),
  from: monthSchema,
  to: monthSchema,
  preconfirmed: z.boolean(),
});
export type ReportParams = z.infer<typeof reportParamsSchema>;

/** Step 14: the confirmation event's payload, checked against the run's envelope (company AND user). */
export const confirmationSchema = z.strictObject({
  orgId: z.string().min(1).max(64),
  userId: z.string().min(1).max(64),
  accept: z.boolean(),
});
export type Confirmation = z.infer<typeof confirmationSchema>;

// ---------------------------------------------------------------------------
// Month math (pure)
// ---------------------------------------------------------------------------

/** Months from `from` to `to`, both inclusive: 2025-06..2026-11 is 18. Zero or less when to < from. */
export function monthsBetween(from: string, to: string): number {
  const [fy, fm] = from.split("-").map(Number) as [number, number];
  const [ty, tm] = to.split("-").map(Number) as [number, number];
  return (ty - fy) * 12 + (tm - fm) + 1;
}

/** The period as SQL dates: the first day of `from`, and the first day AFTER `to` (exclusive). */
export function periodBounds(from: string, to: string): { start: string; end: string } {
  const [ty, tm] = to.split("-").map(Number) as [number, number];
  const endYear = tm === 12 ? ty + 1 : ty;
  const endMonth = tm === 12 ? 1 : tm + 1;
  return { start: `${from}-01`, end: `${endYear}-${String(endMonth).padStart(2, "0")}-01` };
}

/** How many page steps a report of `orders` orders reads (at least one). */
export function pagesFor(orders: number): number {
  return Math.max(1, Math.ceil(orders / REPORT_PAGE_ORDERS));
}

/** The period in words, for messages: "2025-06 to 2026-11", or "2026" for one calendar year. */
export function periodLabel(from: string, to: string): string {
  return from.endsWith("-01") && to.endsWith("-12") && from.slice(0, 4) === to.slice(0, 4) ? from.slice(0, 4) : `${from} to ${to}`;
}

/** The approval event's payload: who approved, for which company (checked against the envelope). */
export const approvalSchema = z.strictObject({
  approverUserId: z.string().min(1).max(64),
  orgId: z.string().min(1).max(64),
});
export type Approval = z.infer<typeof approvalSchema>;

// ---------------------------------------------------------------------------
// Page math (pure)
// ---------------------------------------------------------------------------

/** One page's sums, in whole cents. Small: a few keys per month, product and customer. */
export interface PartialTotals {
  orders: number;
  cents: number;
  months: Record<string, { orders: number; cents: number }>;
  products: Record<string, { units: number; cents: number }>;
  customers: Record<string, { orders: number; cents: number }>;
}

export type PageLine = {
  order_id: string;
  month: string;
  product: string;
  customer: string;
  units: number;
  cents: number;
};

export function emptyTotals(): PartialTotals {
  return { orders: 0, cents: 0, months: {}, products: {}, customers: {} };
}

/** Sums one page's lines. An order's lines are all on the same page (the page is chosen by order). */
export function sumPage(lines: PageLine[]): PartialTotals {
  const t = emptyTotals();
  const seen = new Set<string>();
  for (const l of lines) {
    const firstLine = !seen.has(l.order_id);
    seen.add(l.order_id);
    t.cents += l.cents;
    const m = (t.months[l.month] ??= { orders: 0, cents: 0 });
    m.cents += l.cents;
    const p = (t.products[l.product] ??= { units: 0, cents: 0 });
    p.units += l.units;
    p.cents += l.cents;
    const c = (t.customers[l.customer] ??= { orders: 0, cents: 0 });
    c.cents += l.cents;
    if (firstLine) {
      t.orders += 1;
      m.orders += 1;
      c.orders += 1;
    }
  }
  return t;
}

/** Adds page sums together. Order doesn't matter, so the result is the same on every replay. */
export function mergeTotals(parts: PartialTotals[]): PartialTotals {
  const t = emptyTotals();
  for (const part of parts) {
    t.orders += part.orders;
    t.cents += part.cents;
    for (const [k, v] of Object.entries(part.months)) {
      const m = (t.months[k] ??= { orders: 0, cents: 0 });
      m.orders += v.orders;
      m.cents += v.cents;
    }
    for (const [k, v] of Object.entries(part.products)) {
      const p = (t.products[k] ??= { units: 0, cents: 0 });
      p.units += v.units;
      p.cents += v.cents;
    }
    for (const [k, v] of Object.entries(part.customers)) {
      const c = (t.customers[k] ??= { orders: 0, cents: 0 });
      c.orders += v.orders;
      c.cents += v.cents;
    }
  }
  return t;
}

/** The report as saved and shown: money in the company's units, 2 decimals. */
export interface ReportSummary {
  year: number;
  /** Step 14: the months covered (inclusive). Absent on step 13 summaries. */
  from?: string;
  to?: string;
  orders: number;
  revenue: number;
  by_month: Array<{ month: string; orders: number; revenue: number }>;
  top_products: Array<{ product: string; units: number; revenue: number }>;
  top_customers: Array<{ customer: string; orders: number; spend: number }>;
}

const money = (cents: number) => Math.round(cents) / 100;

/** The finished summary: every month, and the top products and customers by revenue (ties by name). */
export function toSummary(year: number, t: PartialTotals, period?: { from: string; to: string }): ReportSummary {
  const byRevenue = <T extends { cents: number }>(a: [string, T], b: [string, T]) => b[1].cents - a[1].cents || a[0].localeCompare(b[0]);
  return {
    year,
    ...(period ? { from: period.from, to: period.to } : {}),
    orders: t.orders,
    revenue: money(t.cents),
    by_month: Object.entries(t.months)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, v]) => ({ month, orders: v.orders, revenue: money(v.cents) })),
    top_products: Object.entries(t.products)
      .sort(byRevenue)
      .slice(0, TOP_N)
      .map(([product, v]) => ({ product, units: v.units, revenue: money(v.cents) })),
    top_customers: Object.entries(t.customers)
      .sort(byRevenue)
      .slice(0, TOP_N)
      .map(([customer, v]) => ({ customer, orders: v.orders, spend: money(v.cents) })),
  };
}

// ---------------------------------------------------------------------------
// Database helpers (each inside forTenant)
// ---------------------------------------------------------------------------

/** One page: its sums and the cursor for the next page (null when this was the last). */
export async function readReportPage(
  db: TenantDb,
  period: { start: string; end: string },
  afterOrderId: string,
): Promise<{ totals: PartialTotals; next: string | null }> {
  const lines = await db.query<PageLine>(QUERIES.reportPage, [db.orgId, period.start, period.end, afterOrderId, REPORT_PAGE_ORDERS]);
  const totals = sumPage(lines);
  const last = lines.at(-1)?.order_id ?? null;
  // Fewer orders than a full page means there is nothing after it.
  return { totals, next: totals.orders === REPORT_PAGE_ORDERS ? last : null };
}

/** Records a run for the months from..to (inclusive). `year` is the period's first year (for the step 13 tools). */
export async function recordReport(db: TenantDb, runId: string, userId: string, from: string, to: string): Promise<void> {
  const { start, end } = periodBounds(from, to);
  await db.query(QUERIES.reportInsert, [db.orgId, runId, userId, Number(from.slice(0, 4)), start, end]);
}

/** Step 14: how many orders the period holds (the size a confirmation states). */
export async function countReportOrders(db: TenantDb, period: { start: string; end: string }): Promise<number> {
  const rows = await db.query<{ orders: number }>(QUERIES.reportCount, [db.orgId, period.start, period.end]);
  return rows[0]?.orders ?? 0;
}

/** Step 14: cancels a run that has no report yet. Only 'reading' or 'awaiting_confirmation' changes. */
export async function cancelReport(db: TenantDb, runId: string, reason: string): Promise<void> {
  await db.query(QUERIES.reportCancel, [db.orgId, runId, storedReason(reason)]);
}

/** Every stage a run can be in (0015, plus 0016's awaiting_confirmation and cancelled). */
export const REPORT_STAGES = ["reading", "awaiting_confirmation", "awaiting_approval", "published", "refused", "expired", "cancelled"] as const;
export type ReportStage = (typeof REPORT_STAGES)[number];

export type ReportRow = {
  run_id: string;
  user_id: string;
  year: number;
  stage: ReportStage;
  pages_read: number;
  summary: ReportSummary | null;
  approved_by: string | null;
  refused_reason: string | null;
  /** Step 14 (0016): the months covered (inclusive), the size, the progress text and the last change. */
  period_from: string;
  period_to: string;
  estimated_orders: number | null;
  status_message: string | null;
  updated_at: string;
  created_at: string;
  published_at: string | null;
};

/** One of THIS company's runs, or undefined (another company's run and an unknown id look the same). */
export async function readReport(db: TenantDb, runId: string): Promise<ReportRow | undefined> {
  const rows = await db.query<ReportRow>(QUERIES.reportStatus, [db.orgId, runId]);
  return rows[0];
}

/** A reason as stored (0015 allows up to 300 characters). */
export function storedReason(reason: string): string {
  const trimmed = reason.trim() || "the report was stopped";
  return trimmed.length > 300 ? `${trimmed.slice(0, 299)}…` : trimmed;
}

/** Ends a run without publishing ('refused' or 'expired'); only an unfinished run changes. */
export async function endReport(db: TenantDb, runId: string, stage: "refused" | "expired", reason: string): Promise<void> {
  await db.query(QUERIES.reportEnd, [db.orgId, runId, stage, storedReason(reason)]);
}
