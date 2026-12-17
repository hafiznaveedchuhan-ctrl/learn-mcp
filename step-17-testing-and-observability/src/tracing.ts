/**
 * Step 17: custom spans and trace ids (OBSERVABILITY.md).
 *
 * Workers traces already record every fetch, D1, KV, Durable Object, queue and
 * Workflow binding call. These helpers add spans for OUR units of work (one
 * tenant transaction, one queue send, one Workflow start, one consumed message)
 * so a slow or failing tool call shows WHERE the time or the error went.
 * API: https://developers.cloudflare.com/workers/observability/traces/custom-spans/
 *
 * Attributes are ids, names and counts only: never an argument, email, token,
 * connection string or row value (the same rule as the audit log line).
 *
 * Background work is a new invocation with a new trace, so the request's trace
 * id travels with it as an optional `traceId` field next to the tenant envelope
 * (never inside it: the envelope is authority, the trace id is diagnostics). The
 * consumer or Workflow records it as `stockroom.parent_trace_id`, which links
 * the two traces in the dashboard search.
 */
import { tracing } from "cloudflare:workers";
import { z } from "zod";

type AttributeValue = string | number | boolean;
type Attributes = Readonly<Record<string, AttributeValue | undefined>>;

/** A W3C trace id: 32 lowercase hex digits. All zeros means "not traced". */
export const traceIdSchema = z.string().regex(/^[0-9a-f]{32}$/);

/** True where the runtime offers the custom spans API (it may not in local tools). */
function hasTracing(): boolean {
  return typeof tracing?.enterSpan === "function";
}

/** Sets the attributes that have a value. */
function setAll(span: { setAttribute(key: string, value: AttributeValue): unknown }, attributes: Attributes): void {
  for (const [key, value] of Object.entries(attributes)) if (value !== undefined) span.setAttribute(key, value);
}

/**
 * Runs fn inside a named span that ends when fn settles. A thrown error is
 * recorded on the span by its NAME only (messages can hold data), then rethrown.
 */
export async function withSpan<T>(name: string, attributes: Attributes, fn: () => Promise<T>): Promise<T> {
  if (!hasTracing()) return fn();
  return tracing.enterSpan(name, async (span) => {
    setAll(span, attributes);
    try {
      const result = await fn();
      span.setStatus({ code: "ok" });
      return result;
    } catch (error) {
      span.setAttribute("error.type", errorTypeOf(error));
      span.setStatus({ code: "error" });
      throw error;
    }
  });
}

/** The current trace id, or undefined when there is none (no tracing, or all zeros). */
export function currentTraceId(): string | undefined {
  if (!hasTracing()) return undefined;
  const id = tracing.getActiveSpan()?.spanContext().traceId;
  return id && traceIdSchema.safeParse(id).success && !/^0+$/.test(id) ? id : undefined;
}

/** Links background work to the request that started it (see the top comment). */
export function noteParentTrace(parentTraceId: string | undefined): void {
  if (!parentTraceId || !hasTracing()) return;
  tracing.getActiveSpan()?.setAttribute("stockroom.parent_trace_id", parentTraceId);
}

/**
 * A short, data-free name for an error, for logs and spans: a Postgres error's
 * SQLSTATE code (pg_40001), else the error's class name (TypeError), else
 * "unknown". Never the message, which can quote row values or SQL.
 */
export function errorTypeOf(error: unknown): string {
  const e = error as { code?: unknown; name?: unknown } | null;
  if (e && typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code)) return `pg_${e.code}`;
  if (e && typeof e.name === "string" && /^[A-Za-z]{1,40}$/.test(e.name)) return e.name;
  return "unknown";
}
