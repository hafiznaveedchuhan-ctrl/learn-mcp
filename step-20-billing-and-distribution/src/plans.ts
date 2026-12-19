/**
 * Step 20: Stockroom's plans, their monthly limits, and what each tool call
 * costs. ONE file, so the price list, the limits and the costs can't drift
 * apart (NOTES.md has the cost reasoning behind the numbers).
 *
 * Usage is counted in UNITS per company per calendar month (UTC), not in calls,
 * because calls cost us very different amounts (book lesson 17.9: "each call
 * costs you, so count it"):
 *
 *   1 unit    an ordinary tool: one Neon transaction through Hyperdrive
 *   3 units   search by meaning: a Workers AI bge-m3 embedding + a pgvector query
 *   5 units   per started 100 rows of a bulk import: queue messages + many writes
 *  10 units   per month a report covers: a Workflow run + heavy SQL per month
 *   0 units   get_my_plan and upgrade_plan, so a company at its limit can always
 *             see its plan and upgrade
 *
 * The SERVER decides, on every call (src/plan-gate.ts, called from audited()):
 * never the model, a skill, a tool description or a widget.
 */
import { z } from "zod";
import { TOOL_SCOPES, type ToolName } from "./scopes";

export const PLAN_IDS = ["free", "team", "business"] as const;
export const planIdSchema = z.enum(PLAN_IDS);
export type PlanId = z.infer<typeof planIdSchema>;

/** The plans someone can buy (Free is what a company has without paying). */
export const PAID_PLAN_IDS = ["team", "business"] as const;
export const paidPlanIdSchema = z.enum(PAID_PLAN_IDS);
export type PaidPlanId = z.infer<typeof paidPlanIdSchema>;

export interface Plan {
  readonly id: PlanId;
  readonly name: string;
  /** Price per month in US dollars (Stripe test mode). */
  readonly priceUsd: number;
  /** Units a company may use per calendar month (UTC). */
  readonly monthlyUnits: number;
  /** Background work: bulk imports and sales reports. Off on Free. */
  readonly backgroundWork: boolean;
}

export const PLANS: Readonly<Record<PlanId, Plan>> = {
  free: { id: "free", name: "Free", priceUsd: 0, monthlyUnits: 300, backgroundWork: false },
  team: { id: "team", name: "Team", priceUsd: 29, monthlyUnits: 5_000, backgroundWork: true },
  business: { id: "business", name: "Business", priceUsd: 99, monthlyUnits: 25_000, backgroundWork: true },
};

/** A costly call asks the user first when it would use at least this share of the monthly limit. */
export const CONFIRM_SHARE = 0.02;

/** The tools that cost nothing: a blocked company can still look and upgrade. */
export const FREE_TOOLS = ["get_my_plan", "upgrade_plan"] as const;
export type BillingToolName = (typeof FREE_TOOLS)[number];

/** Tools that start background work (imports, reports): not on plans without backgroundWork. */
export const BACKGROUND_TOOLS: ReadonlySet<string> = new Set<ToolName>(["bulk_import_orders", "start_sales_report", "generate_sales_report"]);

/** Search by meaning: an embedding per call. */
const SEARCH_TOOLS: ReadonlySet<string> = new Set<ToolName>(["find_products", "search_sales_policy"]);

/** Rows per bulk-import "batch" for pricing, and units per batch. */
export const IMPORT_ROWS_PER_UNIT_BLOCK = 100;
const IMPORT_UNITS_PER_BLOCK = 5;
/** Units per month a report covers. */
export const REPORT_UNITS_PER_MONTH = 10;

/** Number of months from YYYY-MM to YYYY-MM, both included (0 or less if reversed or malformed). */
function monthsInclusive(from: unknown, to: unknown): number {
  if (typeof from !== "string" || typeof to !== "string") return 0;
  const m = /^(\d{4})-(\d{2})$/;
  const a = m.exec(from);
  const b = m.exec(to);
  if (!a || !b) return 0;
  return (Number(b[1]) - Number(a[1])) * 12 + (Number(b[2]) - Number(a[2])) + 1;
}

/** Data rows in CSV text (lines that aren't blank, minus the header). */
function csvRows(csv: unknown): number {
  if (typeof csv !== "string") return 0;
  const lines = csv.split(/\r?\n/).filter((line) => line.trim() !== "");
  return Math.max(0, lines.length - 1);
}

/**
 * What one call of `tool` with these arguments costs, in units. Never less than
 * 1 for a metered tool, so a malformed argument can't make a call free; the
 * tool's own validation still refuses bad input afterwards.
 */
export function unitsFor(tool: string, args: Record<string, unknown> | undefined): number {
  if ((FREE_TOOLS as readonly string[]).includes(tool)) return 0;
  if (tool === "bulk_import_orders") {
    return Math.max(1, Math.ceil(csvRows(args?.csv) / IMPORT_ROWS_PER_UNIT_BLOCK)) * IMPORT_UNITS_PER_BLOCK;
  }
  if (tool === "start_sales_report") return 12 * REPORT_UNITS_PER_MONTH; // one calendar year
  if (tool === "generate_sales_report") return Math.max(1, monthsInclusive(args?.from_month, args?.to_month)) * REPORT_UNITS_PER_MONTH;
  if (SEARCH_TOOLS.has(tool)) return 3;
  return 1;
}

/** Every tool the server has, metered or free: test/registry.test.ts checks each registered tool is here. */
export const METERED_TOOLS: readonly string[] = Object.keys(TOOL_SCOPES);

/** The calendar month a moment falls in, in UTC: "2026-12". */
export function usageMonth(now: number = Date.now()): string {
  return new Date(now).toISOString().slice(0, 7);
}

/** The first moment of the next UTC month, when usage starts again from 0. */
export function nextReset(now: number = Date.now()): string {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString();
}
