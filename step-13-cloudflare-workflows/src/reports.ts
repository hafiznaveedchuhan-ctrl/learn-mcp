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
 * This file holds what both sides share: the Workflow's params and event
 * schemas, the page math (pure, so deterministic on every replay) and the small
 * database helpers. Every helper runs inside forTenant().
 */
import { z } from "zod";
import { QUERIES } from "./queries";
import type { TenantDb } from "./tenant";

/** The Workflow's name in cloudflare.config.ts. The step number keeps later steps apart. */
export const REPORT_WORKFLOW_NAME = "learn-mcp-step-13-sales-report";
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

const envelopeSchema = z.strictObject({
  orgId: z.string().min(1).max(64),
  userId: z.string().min(1).max(64),
  requestId: z.string().min(1).max(64),
});

/** The Workflow's params: the tenant envelope from the verified request, and the year. */
export const reportParamsSchema = z.strictObject({
  v: z.literal(1),
  envelope: envelopeSchema,
  year: z.number().int().min(2000).max(2100),
});
export type ReportParams = z.infer<typeof reportParamsSchema>;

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
  orders: number;
  revenue: number;
  by_month: Array<{ month: string; orders: number; revenue: number }>;
  top_products: Array<{ product: string; units: number; revenue: number }>;
  top_customers: Array<{ customer: string; orders: number; spend: number }>;
}

const money = (cents: number) => Math.round(cents) / 100;

/** The finished summary: every month, and the top products and customers by revenue (ties by name). */
export function toSummary(year: number, t: PartialTotals): ReportSummary {
  const byRevenue = <T extends { cents: number }>(a: [string, T], b: [string, T]) => b[1].cents - a[1].cents || a[0].localeCompare(b[0]);
  return {
    year,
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
  year: number,
  afterOrderId: string,
): Promise<{ totals: PartialTotals; next: string | null }> {
  const lines = await db.query<PageLine>(QUERIES.reportPage, [db.orgId, `${year}-01-01`, `${year + 1}-01-01`, afterOrderId, REPORT_PAGE_ORDERS]);
  const totals = sumPage(lines);
  const last = lines.at(-1)?.order_id ?? null;
  // Fewer orders than a full page means there is nothing after it.
  return { totals, next: totals.orders === REPORT_PAGE_ORDERS ? last : null };
}

export async function recordReport(db: TenantDb, runId: string, userId: string, year: number): Promise<void> {
  await db.query(QUERIES.reportInsert, [db.orgId, runId, userId, year]);
}

export type ReportRow = {
  run_id: string;
  user_id: string;
  year: number;
  stage: "reading" | "awaiting_approval" | "published" | "refused" | "expired";
  pages_read: number;
  summary: ReportSummary | null;
  approved_by: string | null;
  refused_reason: string | null;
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
