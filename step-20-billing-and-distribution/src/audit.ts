/**
 * Step 16 (SECURITY.md R12, book lesson 19.10): who did what.
 *
 * Every tool call goes through audited() (wired once in createServer, around
 * registerTool), which does two things:
 *   1. ONE structured log line per call, for every tool:
 *        {"audit":"tool_call","org":"…","user":"…","tool":"…","outcome":"…",
 *         "request_id":"…","ms":12,"era":"modern","error_type":null,"trace_id":"…"}
 *      Step 17 added error_type (null, "tool_error" for a refusal, or the thrown
 *      error's data-free name such as pg_40001, see src/tracing.ts) and
 *      trace_id (the Workers trace this call is in, or null), so a log line
 *      leads straight to its trace.
 *      Ids, the tool name, the outcome and timing only: never an argument,
 *      email, name, token or row value, because logs are kept and read widely.
 *   2. For write and admin tools (src/scopes.ts), ONE row in public.audit_log
 *      (0018) with the same fields, in its own forTenant() transaction right
 *      after the tool ran. The connector can't UPDATE or DELETE it.
 *
 * Known limit, written down in SECURITY.md: the audit row is written AFTER the
 * tool's own transaction, not inside it, so a crash between the two can lose
 * that one row. The log line above is the second record of the same call.
 */
import type { ServerContext } from "@modelcontextprotocol/server";
import { requireIdentity, type CallContext } from "./identity";
import { QUERIES } from "./queries";
import { TOOL_SCOPES, WRITE, ADMIN } from "./scopes";
import { forTenant, tenantLog } from "./tenant";
import type { Era } from "./confirm";
import { currentTraceId, errorTypeOf } from "./tracing";
import { planGate, refund } from "./plan-gate";

export type Outcome = "ok" | "refused" | "confirmation_requested" | "error";

/** True for the tools that change something: their calls get an audit row. */
export function isAuditedTool(name: string): boolean {
  const scope = (TOOL_SCOPES as Record<string, string>)[name];
  return scope === WRITE || scope === ADMIN;
}

/** What a tool result means for the audit trail. */
export function outcomeOf(result: unknown): Outcome {
  const r = result as { resultType?: string; isError?: boolean; structuredContent?: { confirmation_required?: boolean } } | undefined;
  if (r?.resultType === "input_required") return "confirmation_requested";
  if (r?.structuredContent?.confirmation_required === true) return "confirmation_requested";
  if (r?.isError === true) return "refused";
  return "ok";
}

/** Writes one audit row. A failure is logged, never thrown: the tool's answer stands. */
export async function recordAudit(ctx: CallContext, tool: string, outcome: Outcome): Promise<void> {
  const { userId, requestId } = requireIdentity(ctx);
  try {
    await forTenant(ctx, (db) => db.query(QUERIES.insertAudit, [db.orgId, userId, tool, outcome, requestId]));
  } catch {
    tenantLog(ctx, `audit: row for ${tool} not written`);
  }
}

/** What kind of failure a call was, without any data: null when it wasn't one. */
export function errorTypeFor(outcome: Outcome, thrown: unknown): string | null {
  if (outcome === "error") return errorTypeOf(thrown);
  if (outcome === "refused") return "tool_error";
  return null;
}

/** The one log line per tool call (ids, the outcome and its error type only). */
export function logToolCall(ctx: CallContext, tool: string, outcome: Outcome, ms: number, era: Era, errorType: string | null = null): void {
  const { orgId, userId, requestId } = requireIdentity(ctx);
  const line = { audit: "tool_call", org: orgId, user: userId, tool, outcome, request_id: requestId, ms, era, error_type: errorType, trace_id: currentTraceId() ?? null };
  console.log(JSON.stringify(line));
}

/**
 * Wraps a tool callback. The callback's LAST argument is always the request
 * context (tools with an input schema get (args, ctx), others (ctx)).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SDK's callback type is generic per tool; the wrapper only reads the last argument.
export function audited<F extends (...args: any[]) => unknown>(tool: string, era: Era, callback: F): F {
  const wrapped = async (...args: unknown[]) => {
    const ctx = args[args.length - 1] as ServerContext;
    const started = Date.now();
    let outcome: Outcome = "error";
    let thrown: unknown;
    // Step 20: the plan check, on every call with a verified identity, BEFORE
    // the tool runs (src/plan-gate.ts). A refusal is the tool's answer.
    const identified = Boolean(ctx?.http?.authInfo?.extra?.identity);
    const toolArgs = args.length > 1 ? (args[0] as Record<string, unknown> | undefined) : undefined;
    let charge = { charged: 0, month: "" };
    try {
      if (identified) {
        const gate = await planGate(ctx, tool, toolArgs);
        if (!gate.ok) {
          outcome = "refused";
          return gate.result;
        }
        charge = gate;
      }
      const result = await callback(...args);
      outcome = outcomeOf(result);
      // Refused, or only asking for confirmation: no costly work was done.
      if (outcome === "refused" || outcome === "confirmation_requested") await refund(ctx, charge.charged, charge.month);
      return result;
    } catch (error) {
      thrown = error;
      throw error;
    } finally {
      // Only for calls that reached the tool with a verified identity.
      if (ctx?.http?.authInfo?.extra?.identity) {
        logToolCall(ctx, tool, outcome, Date.now() - started, era, errorTypeFor(outcome, thrown));
        if (isAuditedTool(tool)) await recordAudit(ctx, tool, outcome);
      }
    }
  };
  return wrapped as unknown as F;
}
