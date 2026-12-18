/**
 * Step 14: the sales report as an MCP task, over MCP with real tokens and the
 * real Workflow behind each task.
 *
 *   TK-1 a Tasks client gets a task handle at once (resultType "task"), and
 *        tasks/get works for it immediately (the spec's MUST)
 *   TK-2 a client WITHOUT the extension gets a plain answer with a run_id (the
 *        server must never send a task to it), and get_report_status follows it
 *   TK-3 tasks/get follows the task from working to completed, with the report
 *        (the fixture's hand-worked totals) as the task's result
 *   TK-4 tasks/cancel terminates the Workflow run: the instance is terminated,
 *        the row is cancelled, nothing is read or published
 *   TK-5 an 18-month report waits in input_required with an elicitation form;
 *        tasks/update with "confirm" builds it, with "decline" cancels it
 *   TK-6 nobody confirms within the timeout: the task is cancelled with a reason
 *   TK-7 a finished task can't be cancelled (-32602)
 *   TK-8 no elicitation: an 18-month report needs confirm_large_report: true
 *        first (nothing starts without it), then runs without asking again
 */
import { CreateTaskResultV2Schema, GetTaskResultV2Schema } from "@modelcontextprotocol/ext-tasks/core/v2";
import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { confirmKey } from "../src/tasks";
import { callTool, type RpcResult, type ToolResult } from "./mcp-client";
import { expectedSummary, paramsFor, plantReport, reportCount, reportRow, waitForStage } from "./report-helpers";
import { setupTwoCompanies, type TwoCompanies } from "./tenancy/companies";
import { LONG, TASKS_ONLY, confirmAnswer, generate, taskCall, taskUpdate, waitForTask, type TaskJson } from "./task-helpers";

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("ReportTasks");
}, 120_000);

const textOf = (res: RpcResult<ToolResult>) => res.result?.content?.[0]?.text ?? res.error?.message ?? "";
const workflowStatus = async (id: string) => (await (await env.SALES_REPORT.get(id)).status()).status;

describe("sales reports as MCP tasks", () => {
  it("TK-1. a Tasks client gets a task handle at once, and tasks/get answers for it immediately", async () => {
    const k = c.karachi;
    const res = await generate(k.member.conn.token, { from_month: "2026-01", to_month: "2026-12" });
    expect(res.error, JSON.stringify(res.error)).toBeUndefined();
    const created = res.result as unknown as TaskJson;
    expect(created.resultType).toBe("task");
    const parsed = CreateTaskResultV2Schema.safeParse(created);
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    expect(created.taskId).toMatch(/^[0-9a-f-]{36}$/);
    expect(created).toMatchObject({ status: "working", pollIntervalMs: 5000 });

    // The row existed before the answer: tasks/get finds it right away.
    const got = await taskCall(k.member.conn.token, "tasks/get", created.taskId);
    expect(got.error).toBeUndefined();
    const valid = GetTaskResultV2Schema.safeParse(got.result);
    expect(valid.success, JSON.stringify(valid.error?.issues)).toBe(true);
    // The task id IS the run id: the fallback tool sees the same run.
    const status = await callTool(k.member.conn.token, "get_report_status", { run_id: created.taskId });
    expect(status.result?.structuredContent).toMatchObject({ run_id: created.taskId, period_from: "2026-01", period_to: "2026-12" });
    await waitForTask(k.member.conn.token, created.taskId, ["completed"]);
  }, 180_000);

  it("TK-2. without the Tasks extension: a plain answer with a run_id, followed by get_report_status", async () => {
    const l = c.lahore;
    const res = await generate(l.member.conn.token, { from_month: "2026-01", to_month: "2026-12" }, {});
    expect(res.result?.isError, textOf(res)).not.toBe(true);
    expect((res.result as { resultType?: string }).resultType).not.toBe("task");
    const runId = res.result?.structuredContent?.run_id as string;
    expect(res.result?.structuredContent).toMatchObject({ months: 12, status: "running" });
    expect(textOf(res)).toMatch(/get_report_status/);
    const row = await waitForStage(l, runId, ["awaiting_approval"]);
    expect(row.summary).toEqual(expectedSummary(l));
    const status = await callTool(l.member.conn.token, "get_report_status", { run_id: runId });
    // The status text now carries the months and the top products and customers.
    // Product names start with the company's marker (test/tenancy/companies.ts).
    expect(textOf(status)).toContain(`Top products: «${l.marker} Rice» 1600`);
    expect(textOf(status)).toMatch(/over 3 month\(s\)/);
  }, 180_000);

  it("TK-3. tasks/get goes from working to completed, with the report as the task's result", async () => {
    const k = c.karachi;
    const created = (await generate(k.member.conn.token, { from_month: "2026-01", to_month: "2026-12" })).result as unknown as TaskJson;
    const done = await waitForTask(k.member.conn.token, created.taskId, ["completed"]);
    expect(done.result?.structuredContent).toEqual({ run_id: created.taskId, stage: "awaiting_approval", report: expectedSummary(k) });
    expect(done.result?.content[0]?.text).toMatch(/4 orders, revenue 1150/);
    expect(GetTaskResultV2Schema.safeParse(done).success).toBe(true);
  }, 180_000);

  it("TK-4. tasks/cancel terminates the Workflow run: nothing is read, saved or published", async () => {
    const k = c.karachi;
    // An 18-month report waits for confirmation: a run that is surely still alive.
    const created = (await generate(k.member.conn.token, LONG)).result as unknown as TaskJson;
    await waitForTask(k.member.conn.token, created.taskId, ["input_required"]);
    // The local test engine shows "waiting" unreliably, and its terminate()
    // aborts the engine together with any socket the step that wrote the stage
    // is still closing. Give that step a moment to finish first.
    await new Promise((r) => setTimeout(r, 3000));

    const cancelled = await taskCall(k.member.conn.token, "tasks/cancel", created.taskId);
    expect(cancelled.error, JSON.stringify(cancelled.error)).toBeUndefined();
    expect(cancelled.result).toMatchObject({ resultType: "complete" });

    // The WORK is stopped, not just the label.
    expect(await workflowStatus(created.taskId)).toBe("terminated");
    expect(await reportRow(k, created.taskId)).toMatchObject({ stage: "cancelled", refused_reason: "cancelled by the user", pages_read: 0, summary: null });
    const task = (await taskCall(k.member.conn.token, "tasks/get", created.taskId)).result!;
    expect(task).toMatchObject({ status: "cancelled", statusMessage: "cancelled by the user" });

    // A late confirmation changes nothing: the run is gone.
    const late = await taskUpdate(k.member.conn.token, created.taskId, { [confirmKey(created.taskId)]: confirmAnswer(true) });
    expect(late.error).toBeUndefined();
    expect((await reportRow(k, created.taskId))?.stage).toBe("cancelled");
  }, 180_000);

  it("TK-5. an 18-month report asks first: confirm builds it, decline cancels it", async () => {
    const l = c.lahore;
    const token = l.member.conn.token;

    const yes = (await generate(token, LONG)).result as unknown as TaskJson;
    const asking = await waitForTask(token, yes.taskId, ["input_required"]);
    const key = confirmKey(yes.taskId);
    expect(Object.keys(asking.inputRequests ?? {})).toEqual([key]);
    expect(asking.inputRequests![key]!.method).toBe("elicitation/create");
    expect(asking.inputRequests![key]!.params.message).toMatch(/covers 18 months \(2025-06 to 2026-11\): about 4 orders in 1 page\(s\)/);
    expect(GetTaskResultV2Schema.safeParse(asking).success).toBe(true);

    const ack = await taskUpdate(token, yes.taskId, { [key]: confirmAnswer(true), "not-a-question": { action: "accept" } });
    expect(ack.error, JSON.stringify(ack.error)).toBeUndefined();
    expect(ack.result).toMatchObject({ resultType: "complete" });
    const built = await waitForTask(token, yes.taskId, ["completed"]);
    expect(built.result?.structuredContent?.report).toEqual(expectedSummary(l, { from: "2025-06", to: "2026-11" }));

    const no = (await generate(token, LONG)).result as unknown as TaskJson;
    await waitForTask(token, no.taskId, ["input_required"]);
    await taskUpdate(token, no.taskId, { [confirmKey(no.taskId)]: confirmAnswer(false) });
    const declined = await waitForTask(token, no.taskId, ["cancelled"]);
    expect(declined.statusMessage).toBe("you declined the 18-month report");
    expect(await reportRow(l, no.taskId)).toMatchObject({ stage: "cancelled", pages_read: 0, summary: null });
  }, 240_000);

  it("TK-6. nobody confirms in time: the task is cancelled with a clear reason", async () => {
    const k = c.karachi;
    const runId = crypto.randomUUID();
    const instance = await introspectWorkflowInstance(env.SALES_REPORT, runId);
    try {
      await instance.modify(async (m) => {
        await m.disableRetryDelays();
        await m.forceEventTimeout({ name: "confirmation" });
      });
      await env.SALES_REPORT.create({ id: runId, params: paramsFor(k.orgId, k.member.user.userId, { from: "2025-06", to: "2026-11", preconfirmed: false }) });
      await instance.waitForStatus("complete");
      expect(await instance.getOutput()).toMatchObject({ stage: "cancelled" });
    } finally {
      await instance.dispose();
    }
    const row = await reportRow(k, runId);
    expect(row).toMatchObject({ stage: "cancelled", summary: null });
    expect(row!.refused_reason).toMatch(/nobody confirmed the 18-month report within 1 day/);
  }, 120_000);

  it("TK-7. a finished task can't be cancelled", async () => {
    const k = c.karachi;
    const done = await plantReport(k, k.member.user.userId, "awaiting_approval", expectedSummary(k));
    const res = await taskCall(k.member.conn.token, "tasks/cancel", done);
    expect(res.error?.code).toBe(-32602);
    expect(res.error?.message).toMatch(/already finished \(completed\)/);
    expect((await reportRow(k, done))?.stage).toBe("awaiting_approval");
  }, 60_000);

  it("TK-8. no elicitation: an 18-month report needs confirm_large_report first, then runs without asking", async () => {
    const l = c.lahore;
    const before = await reportCount(l);
    const ask = await generate(l.member.conn.token, LONG, TASKS_ONLY);
    expect(ask.result?.isError).toBe(true);
    expect(textOf(ask)).toMatch(/covers 18 months .* confirm_large_report: true\. Nothing was started\./);
    expect(await reportCount(l)).toBe(before);

    const go = (await generate(l.member.conn.token, { ...LONG, confirm_large_report: true }, TASKS_ONLY)).result as unknown as TaskJson;
    expect(go.resultType).toBe("task");
    const done = await waitForTask(l.member.conn.token, go.taskId, ["completed", "input_required"]);
    expect(done.status).toBe("completed");

    // Bad ranges are refused before anything starts.
    for (const args of [
      { from_month: "2026-05", to_month: "2026-04" },
      { from_month: "2023-01", to_month: "2026-11" },
      { from_month: "2026-01", to_month: "2099-12" },
    ]) {
      expect((await generate(l.member.conn.token, args)).result?.isError, JSON.stringify(args)).toBe(true);
    }
    expect(await reportCount(l)).toBe(before + 1);
  }, 180_000);
});
