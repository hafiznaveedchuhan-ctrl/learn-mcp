/**
 * Step 17 (README prompt 5): the structured log line per tool call, as a unit
 * test (no database, no network). test/audit.test.ts AU-4 checks the same line
 * end to end through a real tool call.
 *
 *   LG-1 the line has exactly these fields: audit, org, user, tool, outcome,
 *        request_id, ms, era, error_type, trace_id
 *   LG-2 error_type: null for ok and confirmation_requested, "tool_error" for a
 *        refusal, a Postgres SQLSTATE (pg_40001) or a class name for a throw
 *   LG-3 a thrown error's MESSAGE never reaches the line, even when it holds an
 *        email, a token or a connection string
 *   LG-4 audited() logs the type of a thrown error and still rethrows it
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { audited, errorTypeFor, logToolCall } from "../src/audit";
import type { CallContext } from "../src/identity";
import type { TenantContext } from "../src/tenant";
import { errorTypeOf } from "../src/tracing";

function ctxFor(orgId: string): CallContext {
  const identity: TenantContext = { orgId, userId: "user-1", role: "member", tier: "shared", database: "HYPERDRIVE", requestId: "req-1" };
  return { http: { authInfo: { token: "test", clientId: "test", scopes: [], extra: { identity } } } };
}

/** Captures console.log lines that are tool-call log lines, parsed. */
function captureLines(): Array<Record<string, unknown>> {
  const lines: Array<Record<string, unknown>> = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    const text = args.map(String).join(" ");
    if (text.includes('"audit":"tool_call"')) lines.push(JSON.parse(text) as Record<string, unknown>);
  });
  return lines;
}

const SECRET_TEXT = "ayesha@ayeshastore.example Bearer eyJhbGciOi postgres://owner:pw@host/db";

afterEach(() => vi.restoreAllMocks());

describe("tool-call log line", () => {
  it("LG-1. has exactly the agreed fields", () => {
    const lines = captureLines();
    logToolCall(ctxFor("org-a"), "list_orders", "ok", 12, "modern");
    expect(lines).toHaveLength(1);
    expect(Object.keys(lines[0]!).sort()).toEqual(["audit", "era", "error_type", "ms", "org", "outcome", "request_id", "tool", "trace_id", "user"]);
    expect(lines[0]).toMatchObject({ audit: "tool_call", org: "org-a", user: "user-1", tool: "list_orders", outcome: "ok", request_id: "req-1", ms: 12, error_type: null });
  });

  it("LG-2. error_type names the kind of failure without data", () => {
    expect(errorTypeFor("ok", undefined)).toBeNull();
    expect(errorTypeFor("confirmation_requested", undefined)).toBeNull();
    expect(errorTypeFor("refused", undefined)).toBe("tool_error");
    expect(errorTypeFor("error", Object.assign(new Error("x"), { code: "40001" }))).toBe("pg_40001");
    expect(errorTypeFor("error", new TypeError("x"))).toBe("TypeError");
    expect(errorTypeFor("error", "a bare string")).toBe("unknown");
    // A name that isn't a plain word (it could carry data) is not trusted.
    expect(errorTypeOf({ name: "Error: ayesha@x.example" })).toBe("unknown");
  });

  it("LG-3 and LG-4. a thrown error is logged by type only, and still rethrown", async () => {
    const lines = captureLines();
    const failing = audited("list_orders", "modern", async (_ctx: CallContext) => {
      throw new RangeError(SECRET_TEXT);
    });
    await expect(failing(ctxFor("org-a"))).rejects.toThrow(RangeError);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ tool: "list_orders", outcome: "error", error_type: "RangeError" });
    const text = JSON.stringify(lines[0]);
    for (const piece of SECRET_TEXT.split(" ")) expect(text).not.toContain(piece);
  });
});
