/**
 * Step 14: helpers for the MCP Tasks tests. A "Tasks client" declares the
 * io.modelcontextprotocol/tasks extension (and elicitation) in each request's
 * _meta, as the 2026-07-28 spec requires; the server answers task-shaped only then.
 */
import { CONFIRMATION_EVENT } from "../src/reports";
import { mcpRequest, type RpcResult, type ToolResult } from "./mcp-client";

/** A client with the Tasks extension AND elicitation (it can show the confirmation form). */
export const TASKS_AND_FORMS = { extensions: { "io.modelcontextprotocol/tasks": {} }, elicitation: { form: {} } };
/** A client with the Tasks extension but no elicitation. */
export const TASKS_ONLY = { extensions: { "io.modelcontextprotocol/tasks": {} } };

/** The 18-month period the README's diagram talks about (the fixture's orders are all in 2026-09..11). */
export const LONG = { from_month: "2025-06", to_month: "2026-11" } as const;

export { CONFIRMATION_EVENT };

export type TaskJson = {
  resultType?: string;
  taskId: string;
  status: "working" | "input_required" | "completed" | "failed" | "cancelled";
  statusMessage?: string;
  createdAt: string;
  lastUpdatedAt: string;
  ttlMs: number | null;
  pollIntervalMs?: number;
  inputRequests?: Record<string, { method: string; params: { mode?: string; message: string; requestedSchema: Record<string, unknown> } }>;
  result?: { content: Array<{ type: string; text?: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };
  error?: { code: number; message: string };
};

/** generate_sales_report as a client with the given capabilities. */
export function generate(token: string, args: Record<string, unknown>, caps: Record<string, unknown> = TASKS_AND_FORMS) {
  return mcpRequest<ToolResult & Partial<TaskJson>>(token, "tools/call", { name: "generate_sales_report", arguments: args }, "generate_sales_report", caps);
}

/** tasks/get, tasks/cancel or tasks/update (the Mcp-Name header carries the task id, as the spec asks). */
export function taskCall(token: string, method: "tasks/get" | "tasks/cancel", taskId: string): Promise<RpcResult<TaskJson>> {
  return mcpRequest<TaskJson>(token, method, { taskId }, taskId, TASKS_AND_FORMS);
}

export function taskUpdate(token: string, taskId: string, inputResponses: Record<string, unknown>): Promise<RpcResult<Record<string, unknown>>> {
  return mcpRequest<Record<string, unknown>>(token, "tasks/update", { taskId, inputResponses }, taskId, TASKS_AND_FORMS);
}

/** The confirmation answer a client sends for the form (accept + confirm, or decline). */
export const confirmAnswer = (confirm: boolean) => (confirm ? { action: "accept", content: { confirm: true } } : { action: "decline" });

/** Polls tasks/get until the task reaches one of `statuses`. */
export async function waitForTask(token: string, taskId: string, statuses: TaskJson["status"][], timeoutMs = 90_000): Promise<TaskJson> {
  const deadline = Date.now() + timeoutMs;
  let last: RpcResult<TaskJson> | undefined;
  while (Date.now() < deadline) {
    last = await taskCall(token, "tasks/get", taskId);
    if (last.result && statuses.includes(last.result.status)) return last.result;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`task ${taskId}: still ${JSON.stringify(last?.result?.status ?? last?.error)} after ${timeoutMs} ms, wanted ${statuses.join(" or ")}`);
}
