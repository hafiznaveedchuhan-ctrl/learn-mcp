/**
 * Step 14: the ONE place the server knows the MCP Tasks extension
 * (io.modelcontextprotocol/tasks, specification 2026-07-28).
 *
 * The SDK (@modelcontextprotocol/server 2.4.0) has no Tasks module yet, and
 * @modelcontextprotocol/ext-tasks only has the client side, so this file is a
 * small, standard server implementation built on the SDK's extension hooks
 * (the same ones its Skills extension uses):
 *   - the capability: capabilities.extensions["io.modelcontextprotocol/tasks"] = {};
 *   - tasks/get, tasks/update and tasks/cancel as request handlers;
 *   - generate_sales_report (src/server.ts) returns a task (resultType "task")
 *     ONLY to a client that declared the extension in this request's _meta.
 *
 * A task IS a report run: the task id is the Workflow instance id and the
 * sales_reports row's run_id (a random UUID). Nothing about a task is kept in
 * the Worker's memory: every tasks/get reads the row from Neon (company set
 * for row-level security) and the Workflow instance's status, so any copy of
 * the stateless Worker can answer for any task.
 *
 * Who may do what (checked on EVERY call, as the spec requires):
 *   tasks/get, tasks/cancel   the person who started it, or an admin of the company
 *   tasks/update              only the person who started it (it is their confirmation)
 * Another company's task, an unknown id and a task this caller may not touch
 * all get the SAME error ("Task not found", -32602), so a guessed id reveals nothing.
 */
import { env } from "cloudflare:workers";
import { ProtocolError, ProtocolErrorCode, type McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireIdentity, type CallContext } from "./identity";
import {
  CONFIRMATION_EVENT,
  cancelReport,
  monthsBetween,
  pagesFor,
  periodLabel,
  readReport,
  type Confirmation,
  type ReportRow,
  type ReportSummary,
} from "./reports";
import { forTenant, tenantLog } from "./tenant";
import { requireWriteSlot } from "./user-state-client";
import { USER_DATA_NOTE, asUserData } from "./user-data";

export const TASKS_EXTENSION_ID = "io.modelcontextprotocol/tasks";
const CLIENT_CAPABILITIES_KEY = "io.modelcontextprotocol/clientCapabilities";

/** How long a finished task can still be read: the Workflow keeps its instances about as long. */
export const TASK_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** How often a client should poll tasks/get: a page takes seconds, so faster polling gains nothing. */
export const TASK_POLL_MS = 5000;
/** The fixed text for a run whose step kept failing (the engine's own error can hold internals). */
export const FAILED_MESSAGE = "a step kept failing after its retries; start a new report";

const NOT_FOUND = "Task not found";

// ---------------------------------------------------------------------------
// What the client declared in THIS request (2026-07-28: per request, in _meta)
// ---------------------------------------------------------------------------

type Capabilities = { extensions?: Record<string, unknown>; elicitation?: unknown };

function clientCapabilities(ctx: unknown): Capabilities {
  const envelope = (ctx as { mcpReq?: { envelope?: Record<string, unknown> } }).mcpReq?.envelope;
  const caps = envelope?.[CLIENT_CAPABILITIES_KEY];
  return typeof caps === "object" && caps !== null ? (caps as Capabilities) : {};
}

/** True when the client declared the Tasks extension: only then may a tool return a task. */
export function clientSupportsTasks(ctx: unknown): boolean {
  const extensions = clientCapabilities(ctx).extensions;
  return typeof extensions === "object" && extensions !== null && TASKS_EXTENSION_ID in extensions;
}

/**
 * Step 20: true when the client declared URL-mode elicitation (elicitation.url),
 * so it can open a page outside the chat for the user, such as Stripe Checkout.
 * A bare "elicitation: {}" means forms only, so it does not count.
 */
export function clientSupportsUrlElicitation(ctx: unknown): boolean {
  const elicitation = clientCapabilities(ctx).elicitation as { url?: unknown } | undefined;
  return typeof elicitation === "object" && elicitation !== null && typeof elicitation.url === "object" && elicitation.url !== null;
}

/** True when the client can answer an elicitation form (the confirmation of a large report). */
export function clientSupportsElicitation(ctx: unknown): boolean {
  const elicitation = clientCapabilities(ctx).elicitation;
  return typeof elicitation === "object" && elicitation !== null;
}

// ---------------------------------------------------------------------------
// The mapping from a report run to a task (pure, so it is unit-tested)
// ---------------------------------------------------------------------------

/** The Workflow instance's own status ("unknown" when it could not be read). */
export type WorkflowStatus = InstanceStatus["status"];

export type TaskStatus = "working" | "input_required" | "completed" | "failed" | "cancelled";

type TaskBase = {
  taskId: string;
  statusMessage?: string;
  createdAt: string;
  lastUpdatedAt: string;
  ttlMs: number | null;
  pollIntervalMs?: number;
};

/** What tasks/get returns (the SDK adds resultType "complete"). */
export type DetailedTask =
  | (TaskBase & { status: "working" | "cancelled" })
  | (TaskBase & { status: "input_required"; inputRequests: Record<string, ElicitationRequest> })
  | (TaskBase & { status: "completed"; result: CallToolResultJson })
  | (TaskBase & { status: "failed"; error: { code: number; message: string } });

type ElicitationRequest = {
  method: "elicitation/create";
  params: { mode: "form"; message: string; requestedSchema: Record<string, unknown> };
};

type CallToolResultJson = {
  content: Array<{ type: "text"; text: string }>;
  structuredContent: Record<string, unknown>;
  isError?: boolean;
};

/** The key of a run's one confirmation request: fixed per run, never reused for another question. */
export function confirmKey(runId: string): string {
  return `confirm-${runId}`;
}

/** The report in a few lines a model can read out: totals, then the top 3 products and customers. */
export function describeReport(s: ReportSummary): string {
  const period = s.from && s.to ? periodLabel(s.from, s.to) : String(s.year);
  const products = s.top_products.slice(0, 3).map((p) => `${asUserData(p.product)} ${p.revenue}`).join(", ");
  const customers = s.top_customers.slice(0, 3).map((c) => `${asUserData(c.customer)} ${c.spend}`).join(", ");
  return (
    `Report for ${period}: ${s.orders} orders, revenue ${s.revenue}, over ${s.by_month.length} month(s).` +
    (products ? ` Top products: ${products}.` : "") +
    (customers ? ` Top customers: ${customers}.` : "") +
    ` ${USER_DATA_NOTE}`
  );
}

/**
 * The task a run is right now. The row (Neon) says where the job is; the
 * Workflow's own status adds what the row can't know (it was terminated, or a
 * step kept failing).
 */
export function toTaskState(row: ReportRow, workflow: WorkflowStatus): DetailedTask {
  const base: TaskBase = {
    taskId: row.run_id,
    createdAt: row.created_at,
    lastUpdatedAt: row.updated_at,
    ttlMs: TASK_TTL_MS,
    pollIntervalMs: TASK_POLL_MS,
  };
  const months = monthsBetween(row.period_from, row.period_to);
  const label = periodLabel(row.period_from, row.period_to);

  // A built report is the task's result, whatever happens to publishing later.
  if (row.summary && (row.stage === "awaiting_approval" || row.stage === "published" || row.stage === "refused" || row.stage === "expired")) {
    const publishing =
      row.stage === "published"
        ? "It is published."
        : row.stage === "awaiting_approval"
          ? "It waits for a company admin's approval (approve_report) before it is published."
          : `It was not published: ${row.refused_reason ?? row.stage}.`;
    return {
      ...base,
      status: "completed",
      statusMessage: "Report ready",
      result: {
        content: [{ type: "text", text: `${describeReport(row.summary)} ${publishing}` }],
        structuredContent: { run_id: row.run_id, stage: row.stage, report: row.summary },
      },
    };
  }
  // Stopped before a report existed: cancelled (by the user, a declined or
  // unconfirmed report, or the starter losing their membership), with the reason.
  if (row.stage === "cancelled" || row.stage === "refused" || row.stage === "expired" || workflow === "terminated") {
    return { ...base, status: "cancelled", statusMessage: row.refused_reason ?? "the report was cancelled" };
  }
  if (workflow === "errored") {
    return { ...base, status: "failed", statusMessage: FAILED_MESSAGE, error: { code: ProtocolErrorCode.InternalError, message: FAILED_MESSAGE } };
  }
  // The row can say awaiting_confirmation a moment before the Workflow reaches
  // waitForEvent; that is fine, because Workflows buffer an event sent early.
  if (row.stage === "awaiting_confirmation") {
    const orders = row.estimated_orders ?? 0;
    const message =
      `This sales report covers ${months} months (${label}): about ${orders} orders in ${pagesFor(orders)} page(s). ` +
      "Run it? Choose confirm to build it, or decline to cancel it.";
    return {
      ...base,
      status: "input_required",
      statusMessage: "Waiting for your confirmation",
      inputRequests: {
        [confirmKey(row.run_id)]: {
          method: "elicitation/create",
          params: {
            mode: "form",
            message,
            requestedSchema: {
              type: "object",
              properties: { confirm: { type: "boolean", title: "Build this report", description: `Build the ${months}-month report` } },
              required: ["confirm"],
            },
          },
        },
      },
    };
  }
  return { ...base, status: "working", statusMessage: row.status_message ?? "Starting the report" };
}

/** The first answer to a task-returning tools/call (the SDK forwards resultType "task" as is). */
export function createdTask(row: ReportRow, workflow: WorkflowStatus): Record<string, unknown> {
  const task = toTaskState(row, workflow);
  return {
    resultType: "task",
    taskId: task.taskId,
    status: task.status,
    statusMessage: task.statusMessage,
    createdAt: task.createdAt,
    lastUpdatedAt: task.lastUpdatedAt,
    ttlMs: task.ttlMs,
    pollIntervalMs: task.pollIntervalMs,
  };
}

const TERMINAL: ReadonlySet<TaskStatus> = new Set(["completed", "failed", "cancelled"]);

// ---------------------------------------------------------------------------
// Reading a task, with the ownership check
// ---------------------------------------------------------------------------

/** The Workflow instance's status, or "unknown" (the row still answers). */
export async function workflowStatusOf(runId: string): Promise<WorkflowStatus> {
  try {
    return (await (await env.SALES_REPORT.get(runId)).status()).status;
  } catch {
    return "unknown";
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The caller's task, or the SAME "Task not found" error for another company's
 * task, an unknown id, a malformed id and a task this caller may not touch.
 */
async function ownedTask(ctx: CallContext, taskId: string, purpose: "read" | "cancel" | "update"): Promise<ReportRow> {
  const { userId, role } = requireIdentity(ctx);
  if (!UUID.test(taskId)) throw new ProtocolError(ProtocolErrorCode.InvalidParams, NOT_FOUND);
  let row: ReportRow | undefined;
  try {
    // Row-level security: another company's run is not even visible.
    row = await forTenant(ctx, (db) => readReport(db, taskId));
  } catch {
    tenantLog(ctx, `tasks: ${purpose} ${taskId} could not be read`);
    throw new ProtocolError(ProtocolErrorCode.InternalError, "The task could not be read right now. Try again in a moment.");
  }
  const mayTouch = row !== undefined && (row.user_id === userId || (purpose !== "update" && role === "admin"));
  if (!row || !mayTouch) throw new ProtocolError(ProtocolErrorCode.InvalidParams, NOT_FOUND);
  return row;
}

// ---------------------------------------------------------------------------
// The protocol methods
// ---------------------------------------------------------------------------

// Loose on purpose: a malformed id gets the same "Task not found" as a foreign one.
const taskIdParams = z.object({ taskId: z.string().min(1).max(100) });

/** One elicitation answer (2026-07-28 ElicitResult): accept, decline or cancel, with form values. */
const elicitAnswer = z.object({
  action: z.enum(["accept", "decline", "cancel"]),
  content: z.record(z.string(), z.unknown()).optional(),
});

/** Serves the Tasks extension on one per-request server (call before it connects). */
export function attachTasks(mcp: McpServer): void {
  const server = mcp.server;

  server.setRequestHandler("tasks/get", { params: taskIdParams }, async ({ taskId }, ctx: ServerContext) => {
    const row = await ownedTask(ctx, taskId, "read");
    return toTaskState(row, await workflowStatusOf(row.run_id));
  });

  server.setRequestHandler("tasks/update", { params: taskIdParams }, async ({ taskId }, ctx: ServerContext) => {
    await requireWriteSlot(ctx, "tasks/update"); // step 16: first, like the write tools
    const row = await ownedTask(ctx, taskId, "update");
    const { orgId, userId } = requireIdentity(ctx);
    // The SDK lifts inputResponses out of every request's params (they are the
    // multi-round-trip retry field) into ctx.mcpReq.inputResponses, keeping only
    // bare answers. So the handler reads them there, never from params.
    const inputResponses: Record<string, unknown> = ctx.mcpReq.inputResponses ?? {};
    const raw = inputResponses[confirmKey(row.run_id)];
    // Unknown keys, an already-answered question and a task no longer waiting
    // are ignored, as the spec says: the answer is simply acknowledged.
    if (raw === undefined || row.stage !== "awaiting_confirmation") return {};
    const answer = elicitAnswer.safeParse(raw);
    if (!answer.success) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `inputResponses["${confirmKey(row.run_id)}"] is not an elicitation answer`);
    const accept = answer.data.action === "accept" && answer.data.content?.confirm === true;
    // The company and user come from the verified token; the Workflow checks
    // they match the run's own envelope, and that the user is STILL a member.
    const payload: Confirmation = { orgId, userId, accept };
    try {
      await (await env.SALES_REPORT.get(row.run_id)).sendEvent({ type: CONFIRMATION_EVENT, payload });
    } catch {
      tenantLog(ctx, `tasks/update: run ${row.run_id} event not sent`);
      throw new ProtocolError(ProtocolErrorCode.InternalError, "The answer could not be sent right now. Try again in a moment.");
    }
    tenantLog(ctx, `tasks/update: run ${row.run_id} ${accept ? "confirmed" : "declined"}`);
    return {};
  });

  server.setRequestHandler("tasks/cancel", { params: taskIdParams }, async ({ taskId }, ctx: ServerContext) => {
    await requireWriteSlot(ctx, "tasks/cancel"); // step 16: first, like the write tools
    const row = await ownedTask(ctx, taskId, "cancel");
    const workflow = await workflowStatusOf(row.run_id);
    const now = toTaskState(row, workflow);
    if (TERMINAL.has(now.status)) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Cannot cancel task: it has already finished (${now.status})`);
    }
    // Stop the WORK, not just the label: terminate the Workflow run, so no
    // later step can save or publish anything (practice question 4).
    try {
      await (await env.SALES_REPORT.get(row.run_id)).terminate();
    } catch {
      // Already finished or terminated between our read and now: the row update below still applies.
      tenantLog(ctx, `tasks/cancel: run ${row.run_id} terminate failed or was not needed`);
    }
    try {
      await forTenant(ctx, (db) => cancelReport(db, row.run_id, "cancelled by the user"));
    } catch {
      tenantLog(ctx, `tasks/cancel: run ${row.run_id} row not updated`);
    }
    tenantLog(ctx, `tasks/cancel: run ${row.run_id} cancelled`);
    return {};
  });

  server.registerCapabilities({ extensions: { [TASKS_EXTENSION_ID]: {} } });
}
