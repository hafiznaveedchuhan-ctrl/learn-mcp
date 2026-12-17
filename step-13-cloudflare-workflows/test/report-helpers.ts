/**
 * Step 13: small helpers for the sales report tests. The OWNER (test/owner-db.ts)
 * reads and plants report rows, so a test can check what the Workflow wrote
 * without going through the tools, and can start an instance directly with a
 * known id (env.SALES_REPORT.create) to introspect it.
 */
import type { ReportParams, ReportRow, ReportSummary } from "../src/reports";
import { withOwnerTenant } from "./owner-db";
import type { Company } from "./tenancy/companies";

/** The fixture's four orders are all in 2026 (test/sales-fixtures.ts). */
export const REPORT_YEAR = 2026;

/** The Workflow's params for `userId` in company `orgId`: what start_sales_report builds. */
export function paramsFor(orgId: string, userId: string, year = REPORT_YEAR): ReportParams {
  return { v: 1, envelope: { orgId, userId, requestId: `test-${crypto.randomUUID()}` }, year };
}

/** As the owner, in the company's own database: one report row, or null. */
export function reportRow(c: Company, runId: string): Promise<ReportRow | null> {
  return withOwnerTenant(
    c.orgId,
    async (db) =>
      (
        await db.query<ReportRow>(
          `SELECT run_id::text AS run_id, user_id, year, stage, pages_read, summary, approved_by, refused_reason,
                  created_at::text AS created_at, published_at::text AS published_at
             FROM public.sales_reports WHERE org_id = $1 AND run_id = $2::uuid`,
          [c.orgId, runId],
        )
      ).rows[0] ?? null,
    c.binding,
  );
}

/** Polls the row until its stage is one of `stages` (the Workflow runs in the background). */
export async function waitForStage(c: Company, runId: string, stages: ReportRow["stage"][], timeoutMs = 60_000): Promise<ReportRow> {
  const deadline = Date.now() + timeoutMs;
  let row: ReportRow | null = null;
  while (Date.now() < deadline) {
    row = await reportRow(c, runId);
    if (row && stages.includes(row.stage)) return row;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`report ${runId}: still ${row?.stage ?? "missing"} after ${timeoutMs} ms, wanted ${stages.join(" or ")}`);
}

/** As the owner: plants a report row with no Workflow behind it (for the tool and isolation checks). */
export async function plantReport(c: Company, userId: string, stage: ReportRow["stage"], summary: unknown = null): Promise<string> {
  const runId = crypto.randomUUID();
  await withOwnerTenant(
    c.orgId,
    (db) =>
      db.query("INSERT INTO public.sales_reports (org_id, run_id, user_id, year, stage, summary) VALUES ($1, $2::uuid, $3, $4, $5, $6::jsonb)", [
        c.orgId,
        runId,
        userId,
        REPORT_YEAR,
        stage,
        summary === null ? null : JSON.stringify(summary),
      ]),
    c.binding,
  );
  return runId;
}

/** As the owner: how many report runs the company has. */
export function reportCount(c: Company): Promise<number> {
  return withOwnerTenant(
    c.orgId,
    async (db) => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM public.sales_reports WHERE org_id = $1", [c.orgId])).rows[0]!.n,
    c.binding,
  );
}

/**
 * The 2026 summary worked out BY HAND from the fixture (test/sales-fixtures.ts),
 * times the company's quantity scale:
 *   2026-09  O1 Alpha  Rice 2 x 100 + Tea 1 x 50 = 250
 *   2026-10  O2 Beta   Rice 1 x 100 = 100; O3 Alpha Tea 3 x 60 = 180
 *   2026-11  O4 Gamma  Rice 5 x 100 + Tea 2 x 60 = 620
 */
export function expectedSummary(c: Company): ReportSummary {
  const s = c.scale;
  const name = (n: string) => `${c.marker} ${n}`;
  return {
    year: REPORT_YEAR,
    orders: 4,
    revenue: 1150 * s,
    by_month: [
      { month: "2026-09", orders: 1, revenue: 250 * s },
      { month: "2026-10", orders: 2, revenue: 280 * s },
      { month: "2026-11", orders: 1, revenue: 620 * s },
    ],
    top_products: [
      { product: name("Rice"), units: 8 * s, revenue: 800 * s },
      { product: name("Tea"), units: 6 * s, revenue: 350 * s },
    ],
    top_customers: [
      { customer: name("Gamma Mart"), orders: 1, spend: 620 * s },
      { customer: name("Alpha Shop"), orders: 2, spend: 430 * s },
      { customer: name("Beta Store"), orders: 1, spend: 100 * s },
    ],
  };
}
