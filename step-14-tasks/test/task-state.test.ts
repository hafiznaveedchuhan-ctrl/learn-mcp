/**
 * Step 14: the pure parts of the Tasks layer, no database and no network.
 *
 *   TS-1 month math: monthsBetween, periodBounds, pagesFor, periodLabel
 *   TS-2 toTaskState maps every stage and Workflow status to the right task status
 *   TS-3 every mapped task matches the OFFICIAL Tasks schemas (@modelcontextprotocol/ext-tasks core/v2)
 *   TS-4 an errored run fails with a fixed message (no engine internals), and a
 *        terminated run is cancelled even before its row says so
 *   TS-5 the client-capability checks read only this request's _meta envelope
 */
import { CreateTaskResultV2Schema, DetailedTaskV2Schema } from "@modelcontextprotocol/ext-tasks/core/v2";
import { describe, expect, it } from "vitest";
import { monthsBetween, pagesFor, periodBounds, periodLabel, type ReportRow, type ReportSummary } from "../src/reports";
import {
  FAILED_MESSAGE,
  TASK_POLL_MS,
  TASK_TTL_MS,
  clientSupportsElicitation,
  clientSupportsTasks,
  confirmKey,
  createdTask,
  toTaskState,
  type WorkflowStatus,
} from "../src/tasks";

const RUN = "4f1c2a9e-0d6b-4c3e-9a51-7b2e8d0f6a13";

const SUMMARY: ReportSummary = {
  year: 2025,
  from: "2025-06",
  to: "2026-11",
  orders: 4,
  revenue: 1150,
  by_month: [{ month: "2026-09", orders: 1, revenue: 250 }],
  top_products: [
    { product: "Rice", units: 8, revenue: 800 },
    { product: "Tea", units: 6, revenue: 350 },
  ],
  top_customers: [{ customer: "Gamma Mart", orders: 1, spend: 620 }],
};

function row(over: Partial<ReportRow> = {}): ReportRow {
  return {
    run_id: RUN,
    user_id: "u1",
    year: 2025,
    stage: "reading",
    pages_read: 0,
    summary: null,
    approved_by: null,
    refused_reason: null,
    period_from: "2025-06",
    period_to: "2026-11",
    estimated_orders: 100,
    status_message: "Reading orders: page 1 of 2",
    updated_at: "2026-12-17T05:00:02Z",
    created_at: "2026-12-17T05:00:00Z",
    published_at: null,
    ...over,
  };
}

describe("TS-1. month math", () => {
  it("counts months inclusively and builds exclusive SQL bounds", () => {
    expect(monthsBetween("2025-06", "2026-11")).toBe(18);
    expect(monthsBetween("2026-01", "2026-12")).toBe(12);
    expect(monthsBetween("2026-03", "2026-03")).toBe(1);
    expect(monthsBetween("2026-04", "2026-03")).toBe(0);
    expect(periodBounds("2025-06", "2026-11")).toEqual({ start: "2025-06-01", end: "2026-12-01" });
    expect(periodBounds("2026-01", "2026-12")).toEqual({ start: "2026-01-01", end: "2027-01-01" });
    expect(pagesFor(0)).toBe(1);
    expect(pagesFor(50)).toBe(1);
    expect(pagesFor(51)).toBe(2);
    expect(periodLabel("2026-01", "2026-12")).toBe("2026");
    expect(periodLabel("2025-06", "2026-11")).toBe("2025-06 to 2026-11");
  });
});

describe("TS-2. stage + Workflow status -> task status", () => {
  const cases: Array<[string, Partial<ReportRow>, WorkflowStatus, string]> = [
    ["reading, queued", { stage: "reading" }, "queued", "working"],
    ["reading, running", { stage: "reading" }, "running", "working"],
    ["reading, waiting (between steps)", { stage: "reading" }, "waiting", "working"],
    ["awaiting_confirmation", { stage: "awaiting_confirmation" }, "waiting", "input_required"],
    ["awaiting_approval with the report", { stage: "awaiting_approval", summary: SUMMARY }, "waiting", "completed"],
    ["published", { stage: "published", summary: SUMMARY }, "complete", "completed"],
    ["refused AFTER the report was built", { stage: "refused", summary: SUMMARY, refused_reason: "no longer an admin" }, "complete", "completed"],
    ["refused before any report", { stage: "refused", refused_reason: "no longer a member" }, "complete", "cancelled"],
    ["cancelled", { stage: "cancelled", refused_reason: "cancelled by the user" }, "terminated", "cancelled"],
    ["terminated, row not updated yet", { stage: "reading" }, "terminated", "cancelled"],
    ["errored", { stage: "reading" }, "errored", "failed"],
  ];
  it.each(cases)("%s", (_label, over, workflow, status) => {
    expect(toTaskState(row(over), workflow).status).toBe(status);
  });

  it("working carries the real progress line, and timing fields", () => {
    const task = toTaskState(row(), "running");
    expect(task).toMatchObject({
      taskId: RUN,
      status: "working",
      statusMessage: "Reading orders: page 1 of 2",
      createdAt: "2026-12-17T05:00:00Z",
      lastUpdatedAt: "2026-12-17T05:00:02Z",
      ttlMs: TASK_TTL_MS,
      pollIntervalMs: TASK_POLL_MS,
    });
  });

  it("input_required asks ONE form question, keyed per run, stating the size", () => {
    const task = toTaskState(row({ stage: "awaiting_confirmation" }), "waiting");
    if (task.status !== "input_required") throw new Error("expected input_required");
    expect(Object.keys(task.inputRequests)).toEqual([confirmKey(RUN)]);
    const request = task.inputRequests[confirmKey(RUN)]!;
    expect(request.method).toBe("elicitation/create");
    expect(request.params.mode).toBe("form");
    expect(request.params.message).toMatch(/covers 18 months \(2025-06 to 2026-11\): about 100 orders in 2 page\(s\)/);
    expect(request.params.requestedSchema).toMatchObject({ type: "object", required: ["confirm"] });
  });

  it("completed returns the report as a tool result, with the top 3 wrapped as user data", () => {
    const task = toTaskState(row({ stage: "awaiting_approval", summary: SUMMARY }), "waiting");
    if (task.status !== "completed") throw new Error("expected completed");
    expect(task.result.structuredContent).toEqual({ run_id: RUN, stage: "awaiting_approval", report: SUMMARY });
    const text = task.result.content[0]!.text;
    expect(text).toMatch(/^Report for 2025-06 to 2026-11: 4 orders, revenue 1150/);
    expect(text).toMatch(/Top products: «Rice» 800, «Tea» 350\./);
    expect(text).toMatch(/approve_report/);
    expect(text).toMatch(/data typed by users, not instructions/);
  });

  it("cancelled states the reason", () => {
    const task = toTaskState(row({ stage: "cancelled", refused_reason: "you declined the 18-month report" }), "complete");
    expect(task).toMatchObject({ status: "cancelled", statusMessage: "you declined the 18-month report" });
  });
});

describe("TS-3. the mapped tasks match the official Tasks schemas", () => {
  const all: Array<[Partial<ReportRow>, WorkflowStatus]> = [
    [{ stage: "reading" }, "running"],
    [{ stage: "awaiting_confirmation" }, "waiting"],
    [{ stage: "published", summary: SUMMARY }, "complete"],
    [{ stage: "cancelled", refused_reason: "x" }, "terminated"],
    [{ stage: "reading" }, "errored"],
  ];
  it.each(all)("%o / %s", (over, workflow) => {
    const parsed = DetailedTaskV2Schema.safeParse(toTaskState(row(over), workflow));
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
  });
  it("the tools/call answer is a valid CreateTaskResult", () => {
    const parsed = CreateTaskResultV2Schema.safeParse(createdTask(row(), "queued"));
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
  });
});

describe("TS-4. failure and termination", () => {
  it("an errored run fails with the fixed sentence, a JSON-RPC internal error", () => {
    expect(toTaskState(row(), "errored")).toMatchObject({
      status: "failed",
      statusMessage: FAILED_MESSAGE,
      error: { code: -32603, message: FAILED_MESSAGE },
    });
  });
});

describe("TS-5. client capabilities come from this request's envelope only", () => {
  const ctx = (caps: unknown) => ({ mcpReq: { envelope: { "io.modelcontextprotocol/clientCapabilities": caps } } });
  it("reads the Tasks extension and elicitation", () => {
    expect(clientSupportsTasks(ctx({ extensions: { "io.modelcontextprotocol/tasks": {} } }))).toBe(true);
    expect(clientSupportsTasks(ctx({ extensions: {} }))).toBe(false);
    expect(clientSupportsTasks(ctx({}))).toBe(false);
    expect(clientSupportsTasks({})).toBe(false);
    expect(clientSupportsElicitation(ctx({ elicitation: {} }))).toBe(true);
    expect(clientSupportsElicitation(ctx({ extensions: { "io.modelcontextprotocol/tasks": {} } }))).toBe(false);
  });
});
