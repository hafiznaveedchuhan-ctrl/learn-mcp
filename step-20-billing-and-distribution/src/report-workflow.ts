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
 *   estimate size    (step 14) a count, saved with UPDATE ... WHERE stage IN (unfinished)
 *   await confirmation  (step 14, only for a report over 12 months the user has
 *                    not confirmed yet) UPDATE ... WHERE stage = 'reading', then
 *                    step.waitForEvent for the user's answer (tasks/update)
 *   check confirmation  (step 14) reads D1; then resume or cancel, each naming its FROM stage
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
  CONFIRMATION_EVENT,
  CONFIRMATION_TIMEOUT,
  CONFIRM_ABOVE_MONTHS,
  MAX_REPORT_PAGES,
  approvalSchema,
  cancelReport,
  confirmationSchema,
  countReportOrders,
  mergeTotals,
  monthsBetween,
  pagesFor,
  periodBounds,
  periodLabel,
  readReportPage,
  recordReport,
  reportParamsSchema,
  storedReason,
  toSummary,
  type Approval,
  type Confirmation,
  type PartialTotals,
  type ReportParams,
} from "./reports";
import { QUERIES } from "./queries";
import { forTenant, resolveEnvelope, tenantLog, type TenantContext } from "./tenant";
import { noteParentTrace } from "./tracing";
import { NO_BACKGROUND_REASON, planAllowsBackgroundWork } from "./plan-gate";

/** Every database step: 3 retries with growing delays, and a hard time limit. */
const DB_STEP: WorkflowStepConfig = {
  retries: { limit: 3, delay: "10 seconds", backoff: "exponential" },
  timeout: "2 minutes",
};

/** What a step that acts for the starter returns when the starter lost their right. */
type Refused = { refused: string };

export type ReportOutcome =
  | { stage: "published"; run_id: string }
  | { stage: "refused" | "expired" | "cancelled"; run_id: string; reason: string }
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
    const { envelope, from, to, preconfirmed } = parsed.data;
    // Step 17: link this run's trace to the request that started it.
    noteParentTrace(parsed.data.traceId);
    const year = Number(from.slice(0, 4));
    const period = periodBounds(from, to);
    const months = monthsBetween(from, to);
    const label = periodLabel(from, to);

    // 1. The run's row (the tool normally wrote it already).
    const recorded = await step.do("record run", DB_STEP, async () =>
      this.asStarter(parsed.data, runId, async (tenant) => {
        await forTenant(backgroundContext(tenant), (db) => recordReport(db, runId, envelope.userId, from, to));
        return { ok: true as const };
      }),
    );
    if ("refused" in recorded) return { stage: "refused", run_id: runId, reason: recorded.refused };

    // 1b. Step 14: the size, counted before any page is read, so a large report
    //     can say what it will cost and the progress can say "page 2 of 2".
    const size = await step.do("estimate size", DB_STEP, async () =>
      this.asStarter(parsed.data, runId, async (tenant) =>
        forTenant(backgroundContext(tenant), async (db) => {
          const orders = await countReportOrders(db, period);
          const pages = pagesFor(orders);
          await db.query(QUERIES.reportEstimate, [db.orgId, runId, orders, `Counted ${orders} orders (${pages} page(s)) for ${label}`]);
          return { orders, pages };
        }),
      ),
    );
    if ("refused" in size) return { stage: "refused", run_id: runId, reason: size.refused };

    // 1c. Step 14: a report over 12 months waits for the starter's confirmation
    //     (the task shows input_required; the answer comes through tasks/update).
    if (months > CONFIRM_ABOVE_MONTHS && !preconfirmed) {
      const question = `Confirm: this report covers ${months} months (${label}), about ${size.orders} orders in ${size.pages} page(s).`;
      const waiting = await step.do("await confirmation", DB_STEP, async () =>
        this.asStarter(parsed.data, runId, async (tenant) => {
          await forTenant(backgroundContext(tenant), (db) => db.query(QUERIES.reportAwaitConfirm, [db.orgId, runId, question]));
          return { ok: true as const };
        }),
      );
      if ("refused" in waiting) return { stage: "refused", run_id: runId, reason: waiting.refused };

      let answer: unknown;
      try {
        answer = (await step.waitForEvent<Confirmation>("confirmation", { type: CONFIRMATION_EVENT, timeout: CONFIRMATION_TIMEOUT })).payload;
      } catch {
        const reason = `nobody confirmed the ${months}-month report within ${CONFIRMATION_TIMEOUT}; start it again if you still need it`;
        await step.do("mark unconfirmed", DB_STEP, async () => this.cancelRun(parsed.data, runId, reason));
        return { stage: "cancelled", run_id: runId, reason };
      }

      // Authority at run time: the answer must be from the SAME company and
      // user who started it, and that user must STILL be a member right now.
      const verdict = await step.do("check confirmation", DB_STEP, async () => this.checkConfirmation(parsed.data, answer, months));
      if (!verdict.ok) {
        await step.do("mark cancelled", DB_STEP, async () => this.cancelRun(parsed.data, runId, verdict.reason));
        return { stage: "cancelled", run_id: runId, reason: verdict.reason };
      }
      const resumed = await step.do("resume", DB_STEP, async () =>
        this.asStarter(parsed.data, runId, async (tenant) => {
          await forTenant(backgroundContext(tenant), (db) => db.query(QUERIES.reportResume, [db.orgId, runId, `Confirmed; reading ${size.pages} page(s)`]));
          return { ok: true as const };
        }),
      );
      if ("refused" in resumed) return { stage: "refused", run_id: runId, reason: resumed.refused };
    }

    // 2. The year's orders, one keyset page per step. Each step returns only
    //    small partial sums and the next cursor, never raw rows.
    const parts: PartialTotals[] = [];
    let after = "0";
    for (let page = 1; page <= MAX_REPORT_PAGES; page++) {
      const result = await step.do(`read page ${page}`, DB_STEP, async () =>
        this.asStarter(parsed.data, runId, async (tenant) =>
          forTenant(backgroundContext(tenant), async (db) => {
            const read = await readReportPage(db, period, after);
            await db.query(QUERIES.reportPagesRead, [db.orgId, runId, page]);
            // Step 14: real progress for tasks/get, one line per page step.
            await db.query(QUERIES.reportProgress, [db.orgId, runId, `Reading orders: page ${page} of ${Math.max(page, size.pages)}`]);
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
    const summary = await step.do("compute totals", async () => toSummary(year, mergeTotals(parts), { from, to }));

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
    // Step 20: the plan at run time too. A company that cancelled (now Free)
    // stops at its next step, even one that was waiting for a confirmation.
    if (!(await planAllowsBackgroundWork(backgroundContext(who.tenant)))) {
      await this.endRun(params, runId, "refused", NO_BACKGROUND_REASON);
      return { refused: NO_BACKGROUND_REASON };
    }
    return fn(who.tenant);
  }

  /**
   * Step 14: the confirmation must be for THIS company and from the SAME user
   * who started the run, and that user must still be a member NOW (they may
   * have been removed while the run waited). Declining is a clear "no".
   */
  private async checkConfirmation(params: ReportParams, payload: unknown, months: number): Promise<{ ok: true } | { ok: false; reason: string }> {
    const answer = confirmationSchema.safeParse(payload);
    if (!answer.success || answer.data.orgId !== params.envelope.orgId || answer.data.userId !== params.envelope.userId) {
      return { ok: false, reason: "the confirmation did not come from the person who started this report" };
    }
    const starter = await resolveEnvelope(this.env.AUTH_DB, params.envelope);
    if (!starter.ok) {
      return { ok: false, reason: "the person who started it was removed from the company while it waited for confirmation" };
    }
    if (!answer.data.accept) return { ok: false, reason: `you declined the ${months}-month report` };
    return { ok: true };
  }

  /**
   * Step 14: cancels a run that has no report yet, for the company only. Like
   * endRun, it runs as role "member" (the least) when the starter is gone: it
   * can only mark this run cancelled.
   */
  private async cancelRun(params: ReportParams, runId: string, reason: string): Promise<{ ended: true }> {
    const ctx = await this.endIdentity(params, runId, "cancelled");
    if (!ctx) return { ended: true };
    await forTenant(ctx, (db) => cancelReport(db, runId, reason));
    tenantLog(ctx, `report ${runId}: cancelled`);
    return { ended: true };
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
    const ctx = await this.endIdentity(params, runId, stage);
    if (!ctx) return { ended: true };
    await forTenant(ctx, (db) => db.query(QUERIES.reportEnd, [db.orgId, runId, stage, storedReason(reason)]));
    tenantLog(ctx, `report ${runId}: ${stage}`);
    return { ended: true };
  }

  /** The least identity that may end a run: the company's database, as role "member". */
  private async endIdentity(params: ReportParams, runId: string, stage: string): Promise<ReturnType<typeof backgroundContext> | undefined> {
    const who = await resolveEnvelope(this.env.AUTH_DB, params.envelope);
    const company = who.ok ? who.tenant : who.companyDatabase;
    if (!company) {
      console.error(`org:${params.envelope.orgId} report ${runId}: ${stage}, but the company is not set up; nothing written`);
      return undefined;
    }
    const identity: TenantContext = {
      orgId: params.envelope.orgId,
      userId: params.envelope.userId,
      role: "member",
      tier: company.tier,
      database: company.database,
      requestId: params.envelope.requestId,
    };
    return backgroundContext(identity);
  }
}
