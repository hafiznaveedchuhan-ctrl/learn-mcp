/**
 * Step 13: the SalesReportWorkflow, run for real in the Workers runtime and
 * controlled through the test plugin's Workflow introspection.
 *
 *   W-1 through the tools: start_sales_report -> awaiting_approval with the
 *       hand-worked totals -> approve_report -> published
 *   W-2 a page step fails once: the step is retried and the run still completes
 *   W-3 nobody approves in time: the run ends as expired, nothing published
 *   W-4 replay safety: every write the steps make, run again, changes nothing,
 *       and the page math gives the same answer in any order
 *   W-5 a step that keeps failing: the instance errors, and get_report_status
 *       shows a fixed sentence, never the engine's own error text
 */
import { introspectWorkflow, introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { QUERIES } from "../src/queries";
import { APPROVAL_EVENT, mergeTotals, sumPage, toSummary, type PageLine } from "../src/reports";
import { callTool, type RpcResult, type ToolResult } from "./mcp-client";
import { callConfirmed } from "./confirm-helpers";
import { withOwnerTenant } from "./owner-db";
import { REPORT_YEAR, expectedSummary, paramsFor, reportRow, waitForStage } from "./report-helpers";
import { setupTwoCompanies, type TwoCompanies } from "./tenancy/companies";

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("Reporter");
}, 120_000);

const textOf = (res: RpcResult<ToolResult>) => res.result?.content[0]?.text ?? res.error?.message ?? "";
const sc = (res: RpcResult<ToolResult>) => (res.result?.structuredContent ?? {}) as Record<string, unknown>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("the sales report Workflow", () => {
  it("W-1. start -> awaiting_approval with the right totals -> approve -> published, all through the tools", async () => {
    const k = c.karachi;
    // The run id is chosen inside the tool, so watch every instance created from now on.
    const watcher = await introspectWorkflow(env.SALES_REPORT);
    try {
      await watcher.modifyAll(async (m) => {
        await m.disableRetryDelays();
      });

      const started = await callTool(k.member.conn.token, "start_sales_report", { year: REPORT_YEAR });
      expect(started.result?.isError, textOf(started)).not.toBe(true);
      const runId = sc(started).run_id as string;
      expect(sc(started)).toMatchObject({ year: REPORT_YEAR, status: "running" });
      expect(runId).toMatch(/^[0-9a-f-]{36}$/);

      // Poll the status tool, like the model would.
      let status: Record<string, unknown> = {};
      for (let i = 0; i < 60; i++) {
        status = sc(await callTool(k.member.conn.token, "get_report_status", { run_id: runId }));
        if (status.stage !== "reading") break;
        await sleep(1_000);
      }
      expect(status).toMatchObject({ stage: "awaiting_approval", year: REPORT_YEAR, error: null, refused_reason: null });
      expect(status.report).toEqual(expectedSummary(k));
      expect(status.pages_read).toBe(1);

      // The admin approves (the member started it: the two may differ).
      const approved = await callConfirmed(k.admin.conn.token, "approve_report", { run_id: runId });
      expect(approved.result?.isError, textOf(approved)).not.toBe(true);
      expect(sc(approved)).toEqual({ run_id: runId, status: "approval_sent" });

      const row = await waitForStage(k, runId, ["published", "refused"]);
      expect(row.stage).toBe("published");
      expect(row.approved_by).toBe(k.admin.user.userId);
      expect(row.published_at).not.toBeNull();

      const [instance] = await watcher.get();
      expect(instance).toBeDefined();
      await instance!.waitForStatus("complete");
      expect(await instance!.getOutput()).toEqual({ stage: "published", run_id: runId });

      const done = sc(await callTool(k.admin.conn.token, "get_report_status", { run_id: runId }));
      expect(done).toMatchObject({ stage: "published", approved_by_you: true, workflow_status: "complete" });
    } finally {
      await watcher.dispose();
    }
  }, 180_000);

  it("W-2. 'read page 1' fails once: the step is retried and the run still completes", async () => {
    const l = c.lahore; // enterprise database
    const runId = crypto.randomUUID();
    const instance = await introspectWorkflowInstance(env.SALES_REPORT, runId);
    try {
      await instance.modify(async (m) => {
        await m.disableRetryDelays();
        await m.mockStepError({ name: "read page 1" }, new Error("Neon hiccup (test)"), 1);
        await m.mockEvent({ type: APPROVAL_EVENT, payload: { approverUserId: l.admin.user.userId, orgId: l.orgId } });
      });
      await env.SALES_REPORT.create({ id: runId, params: paramsFor(l.orgId, l.member.user.userId) });

      await instance.waitForStatus("complete");
      expect(await instance.getOutput()).toEqual({ stage: "published", run_id: runId });
      const row = await reportRow(l, runId);
      expect(row).toMatchObject({ stage: "published", approved_by: l.admin.user.userId, pages_read: 1 });
      expect(row!.summary).toEqual(expectedSummary(l));
    } finally {
      await instance.dispose();
    }
  }, 120_000);

  it("W-3. nobody approves in time: the run ends as expired and nothing is published", async () => {
    const k = c.karachi;
    const runId = crypto.randomUUID();
    const instance = await introspectWorkflowInstance(env.SALES_REPORT, runId);
    try {
      await instance.modify(async (m) => {
        await m.disableRetryDelays();
        await m.forceEventTimeout({ name: "approval" });
      });
      await env.SALES_REPORT.create({ id: runId, params: paramsFor(k.orgId, k.admin.user.userId) });

      await instance.waitForStatus("complete");
      expect(await instance.getOutput()).toMatchObject({ stage: "expired", run_id: runId });
      const row = await reportRow(k, runId);
      expect(row).toMatchObject({ stage: "expired", approved_by: null, published_at: null });
      expect(row!.refused_reason).toMatch(/nobody approved it within 7 days/);

      // An expired run can't be approved any more.
      const late = await callTool(k.admin.conn.token, "approve_report", { run_id: runId });
      expect(late.result?.isError).toBe(true);
      expect(textOf(late)).toMatch(/is expired, so it can't be approved now/);
    } finally {
      await instance.dispose();
    }
  }, 120_000);

  it("W-4. replay safety: every step's write, run again on a published run, changes nothing", async () => {
    const l = c.lahore;
    const runId = crypto.randomUUID();
    const instance = await introspectWorkflowInstance(env.SALES_REPORT, runId);
    try {
      await instance.modify(async (m) => {
        await m.disableRetryDelays();
        await m.mockEvent({ type: APPROVAL_EVENT, payload: { approverUserId: l.admin.user.userId, orgId: l.orgId } });
      });
      await env.SALES_REPORT.create({ id: runId, params: paramsFor(l.orgId, l.admin.user.userId) });
      await instance.waitForStatus("complete");
    } finally {
      await instance.dispose();
    }
    const before = await reportRow(l, runId);
    expect(before?.stage).toBe("published");

    // The same SQL the steps run, replayed with the same (and with stale) arguments.
    const changed = await withOwnerTenant(
      l.orgId,
      async (db) => {
        const n = async (sql: string, params: unknown[]) => (await db.query(sql, params)).rowCount ?? 0;
        return {
          record: await n(QUERIES.reportInsert, [l.orgId, runId, l.admin.user.userId, REPORT_YEAR, `${REPORT_YEAR}-01-01`, `${REPORT_YEAR + 1}-01-01`]),
          // Step 14 writes: the size, the confirmation wait, the resume, the progress line and a cancel.
          estimate: await n(QUERIES.reportEstimate, [l.orgId, runId, 99, "a stale estimate"]),
          awaitConfirm: await n(QUERIES.reportAwaitConfirm, [l.orgId, runId, "a stale question"]),
          resume: await n(QUERIES.reportResume, [l.orgId, runId, "a stale resume"]),
          progress: await n(QUERIES.reportProgress, [l.orgId, runId, "a stale progress line"]),
          cancel: await n(QUERIES.reportCancel, [l.orgId, runId, "a stale cancel"]),
          pagesBack: await n(QUERIES.reportPagesRead, [l.orgId, runId, 0]),
          save: await n(QUERIES.reportSave, [l.orgId, runId, JSON.stringify({ note: "a stale replay" })]),
          end: await n(QUERIES.reportEnd, [l.orgId, runId, "refused", "a stale replay"]),
          publish: await n(QUERIES.reportPublish, [l.orgId, runId, "someone-else"]),
        };
      },
      l.binding,
    );
    expect(changed).toEqual({ record: 0, estimate: 0, awaitConfirm: 0, resume: 0, progress: 0, cancel: 0, pagesBack: 0, save: 0, end: 0, publish: 0 });
    expect(await reportRow(l, runId)).toEqual(before);

    // The page math: an order's lines count it once, and pages add up the same in any order.
    const line = (order_id: string, month: string, product: string, customer: string, units: number, cents: number): PageLine => ({
      order_id,
      month,
      product,
      customer,
      units,
      cents,
    });
    const page1 = sumPage([line("1", "2026-01", "Rice", "Alpha", 2, 20_000), line("1", "2026-01", "Tea", "Alpha", 1, 5_000)]);
    const page2 = sumPage([line("2", "2026-02", "Rice", "Beta", 1, 10_001)]);
    expect(page1.orders).toBe(1);
    expect(toSummary(2026, mergeTotals([page1, page2]))).toEqual(toSummary(2026, mergeTotals([page2, page1])));
    expect(toSummary(2026, mergeTotals([page1, page2])).revenue).toBe(350.01);
  }, 120_000);

  it("W-5. a step that keeps failing errors the instance; get_report_status shows a fixed sentence, not the engine's text", async () => {
    const k = c.karachi;
    const runId = crypto.randomUUID();
    const instance = await introspectWorkflowInstance(env.SALES_REPORT, runId);
    try {
      await instance.modify(async (m) => {
        await m.disableRetryDelays();
        await m.mockStepError({ name: "save report" }, new Error("SECRET-INTERNAL-DETAIL (test)"));
      });
      await env.SALES_REPORT.create({ id: runId, params: paramsFor(k.orgId, k.admin.user.userId) });
      await instance.waitForStatus("errored");

      const res = await callTool(k.admin.conn.token, "get_report_status", { run_id: runId });
      expect(sc(res)).toMatchObject({ stage: "reading", workflow_status: "errored", report: null });
      expect(sc(res).error).toMatch(/a step kept failing after its retries/);
      expect(JSON.stringify(res.result)).not.toMatch(/SECRET-INTERNAL-DETAIL/);
    } finally {
      await instance.dispose();
    }
  }, 120_000);
});
