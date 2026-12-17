/**
 * Step 13: the SalesReportWorkflow (Cloudflare Workflows), declared in
 * cloudflare.config.ts and exported from src/index.ts, so it runs inside the
 * same Worker that serves /mcp.
 *
 * Durable execution: run() is a list of NAMED steps. Each finished step's
 * result is saved by Cloudflare; after a crash, a redeploy or a retry, run()
 * is replayed from the top and every finished step returns its saved result
 * instead of running again. So:
 *   - every side effect (a query, a write) lives INSIDE a step.do();
 *   - code between steps is pure (no I/O, no clock, no randomness);
 *   - every step is safe to run twice (idempotent), because a step that failed
 *     half-way is run again from its start.
 *
 * The steps, and why each is idempotent:
 *   record run       INSERT ... ON CONFLICT (run_id) DO NOTHING
 *   read page N      a read of a fixed keyset page (same orders every time),
 *                    plus pages_read = GREATEST(...), which never moves back
 *   compute totals   pure math on the saved page results
 *   save report      UPDATE ... WHERE stage = 'reading': only the first save matches
 *   approval         step.waitForEvent: the instance sleeps (no CPU, no cost)
 *                    until approve_report sends the event, or 7 days pass
 *   check authority  reads D1 only
 *   publish          UPDATE ... WHERE stage = 'awaiting_approval': only once
 *
 * Authority at run time (AGENTS.md): the run carries the tenant envelope from
 * the verified request that started it. Before reading, saving and publishing,
 * the starter is re-checked in D1 (resolveEnvelope); before publishing, the
 * APPROVER is re-checked too and must still be an admin of THIS company. If a
 * right is gone, the run ends as 'refused' with a reason and nothing is published.
 */
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import { backgroundContext } from "./identity";
import {
  APPROVAL_EVENT,
  APPROVAL_TIMEOUT,
  MAX_REPORT_PAGES,
  approvalSchema,
  mergeTotals,
  readReportPage,
  recordReport,
  reportParamsSchema,
  storedReason,
  toSummary,
  type Approval,
  type PartialTotals,
  type ReportParams,
} from "./reports";
import { QUERIES } from "./queries";
import { forTenant, resolveEnvelope, tenantLog, type TenantContext } from "./tenant";

/** Every database step: 3 retries with growing delays, and a hard time limit. */
const DB_STEP: WorkflowStepConfig = {
  retries: { limit: 3, delay: "10 seconds", backoff: "exponential" },
  timeout: "2 minutes",
};

/** What a step that acts for the starter returns when the starter lost their right. */
type Refused = { refused: string };

export type ReportOutcome =
  | { stage: "published"; run_id: string }
  | { stage: "refused" | "expired"; run_id: string; reason: string }
  | { stage: "invalid"; run_id: string };

export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: Readonly<WorkflowEvent<ReportParams>>, step: WorkflowStep): Promise<ReportOutcome> {
    const runId = event.instanceId;
    // The params come from start_sales_report, but are checked anyway: a run
    // with bad params writes nothing at all.
    const parsed = reportParamsSchema.safeParse(event.payload);
    if (!parsed.success) {
      console.error(`report ${runId}: invalid params, nothing written`);
      return { stage: "invalid", run_id: runId };
    }
    const { envelope, year } = parsed.data;

    // 1. The run's row (start_sales_report normally wrote it already).
    const recorded = await step.do("record run", DB_STEP, async () =>
      this.asStarter(parsed.data, runId, async (tenant) => {
        await forTenant(backgroundContext(tenant), (db) => recordReport(db, runId, envelope.userId, year));
        return { ok: true as const };
      }),
    );
    if ("refused" in recorded) return { stage: "refused", run_id: runId, reason: recorded.refused };

    // 2. The year's orders, one keyset page per step. Each step returns only
    //    small partial sums and the next cursor, never raw rows.
    const parts: PartialTotals[] = [];
    let after = "0";
    for (let page = 1; page <= MAX_REPORT_PAGES; page++) {
      const result = await step.do(`read page ${page}`, DB_STEP, async () =>
        this.asStarter(parsed.data, runId, async (tenant) =>
          forTenant(backgroundContext(tenant), async (db) => {
            const read = await readReportPage(db, year, after);
            await db.query(QUERIES.reportPagesRead, [db.orgId, runId, page]);
            return read;
          }),
        ),
      );
      if ("refused" in result) return { stage: "refused", run_id: runId, reason: result.refused };
      parts.push(result.totals);
      if (result.next === null) break;
      after = result.next;
    }

    // 3. Pure: the same saved pages always give the same summary.
    const summary = await step.do("compute totals", async () => toSummary(year, mergeTotals(parts)));

    // 4. Save it once, for the starter (still a member?).
    const saved = await step.do("save report", DB_STEP, async () =>
      this.asStarter(parsed.data, runId, async (tenant) => {
        await forTenant(backgroundContext(tenant), (db) => db.query(QUERIES.reportSave, [db.orgId, runId, JSON.stringify(summary)]));
        return { ok: true as const };
      }),
    );
    if ("refused" in saved) return { stage: "refused", run_id: runId, reason: saved.refused };

    // 5. Wait for an admin's approval. While it waits the instance is paused:
    //    no CPU, no memory, nothing billed; any copy of the Worker can wake it.
    let approval: unknown;
    try {
      approval = (await step.waitForEvent<Approval>("approval", { type: APPROVAL_EVENT, timeout: APPROVAL_TIMEOUT })).payload;
    } catch {
      const reason = `nobody approved it within ${APPROVAL_TIMEOUT}; start a new report`;
      await step.do("mark expired", DB_STEP, async () => this.endRun(parsed.data, runId, "expired", reason));
      return { stage: "expired", run_id: runId, reason };
    }

    // 6. Right before publishing: are the approver and the starter still allowed?
    const verdict = await step.do("check authority", DB_STEP, async () => this.checkAuthority(parsed.data, approval));
    if (!verdict.ok) {
      await step.do("mark refused", DB_STEP, async () => this.endRun(parsed.data, runId, "refused", verdict.reason));
      return { stage: "refused", run_id: runId, reason: verdict.reason };
    }

    // 7. Publish once.
    await step.do("publish", DB_STEP, async () =>
      this.asStarter(parsed.data, runId, async (tenant) => {
        await forTenant(backgroundContext(tenant), (db) => db.query(QUERIES.reportPublish, [db.orgId, runId, verdict.approverUserId]));
        return { ok: true as const };
      }),
    );
    return { stage: "published", run_id: runId };
  }

  /**
   * Runs `fn` as the run's starter, re-checked in D1 RIGHT NOW. If they are no
   * longer a member, the run is ended as refused (with a reason) and `fn` never runs.
   */
  private async asStarter<T>(params: ReportParams, runId: string, fn: (tenant: TenantContext) => Promise<T>): Promise<T | Refused> {
    const who = await resolveEnvelope(this.env.AUTH_DB, params.envelope);
    if (!who.ok) {
      await this.endRun(params, runId, "refused", who.reason);
      return { refused: who.reason };
    }
    return fn(who.tenant);
  }

  /** The approval event must be for THIS company, from someone who is an admin of it NOW. */
  private async checkAuthority(params: ReportParams, payload: unknown): Promise<{ ok: true; approverUserId: string } | { ok: false; reason: string }> {
    const approval = approvalSchema.safeParse(payload);
    if (!approval.success || approval.data.orgId !== params.envelope.orgId) {
      return { ok: false, reason: "the approval was not for this company" };
    }
    const approver = await resolveEnvelope(this.env.AUTH_DB, {
      orgId: params.envelope.orgId,
      userId: approval.data.approverUserId,
      requestId: params.envelope.requestId,
    });
    if (!approver.ok || approver.tenant.role !== "admin") {
      return { ok: false, reason: "the person who approved it is no longer an admin of the company" };
    }
    const starter = await resolveEnvelope(this.env.AUTH_DB, params.envelope);
    if (!starter.ok) return { ok: false, reason: "the person who started it is no longer a member of the company" };
    return { ok: true, approverUserId: approval.data.approverUserId };
  }

  /**
   * Ends the run without publishing ('refused' or 'expired'), for the company
   * only. When the starter was REMOVED there is no current role to act with, so
   * this one write runs as the server (role "member", the least): it can only
   * mark this run ended, never read or publish a report.
   */
  private async endRun(params: ReportParams, runId: string, stage: "refused" | "expired", reason: string): Promise<{ ended: true }> {
    const who = await resolveEnvelope(this.env.AUTH_DB, params.envelope);
    const company = who.ok ? who.tenant : who.companyDatabase;
    if (!company) {
      console.error(`org:${params.envelope.orgId} report ${runId}: ${stage}, but the company is not set up; nothing written`);
      return { ended: true };
    }
    const identity: TenantContext = {
      orgId: params.envelope.orgId,
      userId: params.envelope.userId,
      role: "member",
      tier: company.tier,
      database: company.database,
      requestId: params.envelope.requestId,
    };
    const ctx = backgroundContext(identity);
    await forTenant(ctx, (db) => db.query(QUERIES.reportEnd, [db.orgId, runId, stage, storedReason(reason)]));
    tenantLog(ctx, `report ${runId}: ${stage}`);
    return { ended: true };
  }
}
