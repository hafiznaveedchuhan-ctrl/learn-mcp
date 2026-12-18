/**
 * Step 16 (README prompt 7, SECURITY.md R10): no secret leaks into logs, tool
 * results or protocol errors.
 *
 *   SE-1 every console line and every response body during normal calls and
 *        error paths (a bad token, a refused confirmation, a forged state, a
 *        refused webhook, a scope refusal) is free of: the Better Auth secret,
 *        the confirmation key, any bearer token used, a postgres:// URL with a
 *        password, and the webhook secret
 *   SE-2 the confirmation state carries no secret: it is signed, not encrypted,
 *        so its readable payload must hold only the tool, a hash and the word
 *   SE-3 the Worker's own code never reads a connection string or prints env
 */
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { callTool, mcpRequest } from "./mcp-client";
import { confirmationOf } from "./confirm-helpers";
import { MCP_URL, connectNewUser, signWithServerKeys, type Connection } from "./oauth";
import { exports } from "cloudflare:workers";

const WEBHOOK_SECRET = `whsec_${btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => 100 + i)))}`;

let admin: Connection;
let logs: string[];

beforeAll(async () => {
  admin = await connectNewUser("Secrets Admin");
}, 60_000);

afterEach(() => vi.restoreAllMocks());

function captureLogs(): void {
  logs = [];
  for (const level of ["log", "error", "warn", "info", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a) ?? String(a))).join(" "));
    });
  }
}

/** Everything that must never appear in a log line or a response. */
function forbidden(tokens: string[]): Array<[string, RegExp | string]> {
  return [
    ["BETTER_AUTH_SECRET", env.BETTER_AUTH_SECRET],
    ["REQUEST_STATE_KEY", env.REQUEST_STATE_KEY],
    ["webhook secret", WEBHOOK_SECRET],
    ["postgres URL with a password", /postgres(ql)?:\/\/[^:\s/]+:[^@\s]+@/],
    ...tokens.map((t, i): [string, string] => [`bearer token ${i}`, t]),
  ];
}

function expectClean(haystack: string, tokens: string[], where: string): void {
  for (const [what, needle] of forbidden(tokens)) {
    if (typeof needle === "string") expect(haystack.includes(needle), `${what} in ${where}`).toBe(false);
    else expect(needle.test(haystack), `${what} in ${where}`).toBe(false);
  }
}

describe("secrets never leak", () => {
  it("SE-1. logs and responses stay clean on normal calls and error paths", async () => {
    captureLogs();
    const responses: string[] = [];
    const keep = (x: unknown) => responses.push(JSON.stringify(x));

    // A forged token signed with our keys but for another audience, and a garbage one.
    const foreign = await signWithServerKeys({ sub: admin.userId, org_id: admin.orgId, aud: "https://other.example/mcp" });
    const tokens = [admin.token, foreign, "garbage.token.value"];
    for (const t of [foreign, "garbage.token.value"]) {
      const res = await exports.default.fetch(MCP_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${t}` },
        body: "{}",
      });
      keep({ status: res.status, headers: [...res.headers], body: await res.text() });
    }

    // Normal reads and writes.
    keep(await callTool(admin.token, "list_orders", {}));
    keep(await callTool(admin.token, "get_company_settings", {}));
    keep(await callTool(admin.token, "update_company_settings", { sales_threshold: 1000 }));

    // A confirmation: asked, refused with a wrong word, and a forged state at the seam.
    const asked = await callTool(admin.token, "clear_draft", {});
    keep(asked);
    const needed = confirmationOf(asked)!;
    keep(await callTool(admin.token, "clear_draft", { confirmation_token: needed.confirmation_token, confirm_text: "wrong" }));
    keep(await callTool(admin.token, "clear_draft", { confirmation_token: "v1.AAAA.BBBB", confirm_text: "CLEAR" }));
    keep(
      await mcpRequest(admin.token, "tools/call", { name: "clear_draft", arguments: {}, requestState: "v1.forged.state", inputResponses: {} }, "clear_draft", { elicitation: {} }),
    );

    // A webhook subscription refused (unsafe URL) and one accepted: the secret is never echoed.
    for (const url of ["https://127.0.0.1/hook", "https://hooks.stockroom-test.com/se1"]) {
      keep(
        await mcpRequest(
          admin.token,
          "events/subscribe",
          { name: "order.created", arguments: {}, delivery: { mode: "webhook", url, secret: WEBHOOK_SECRET }, cursor: null },
          "order.created",
        ),
      );
    }

    // Unknown tool and bad input.
    keep(await callTool(admin.token, "no_such_tool", {}));
    keep(await callTool(admin.token, "create_order", { customer_email: "x", lines: [] }));

    expect(logs.length + responses.length).toBeGreaterThan(10);
    expectClean(logs.join("\n"), tokens, "logs");
    expectClean(responses.join("\n"), tokens, "responses");
  }, 120_000);

  it("SE-2. the confirmation state is readable, so it holds only the tool, a hash and the word", async () => {
    const asked = await callTool(admin.token, "clear_draft", {});
    const state = confirmationOf(asked)!.confirmation_token;
    const [prefix, body] = state.split(".");
    expect(prefix).toBe("v1");
    const decoded = JSON.parse(atob(body!.replace(/-/g, "+").replace(/_/g, "/"))) as { p: Record<string, unknown>; exp: number; b: string };
    expect(Object.keys(decoded.p).sort()).toEqual(["argsHash", "expect", "tool"]);
    expect(decoded.p).toMatchObject({ tool: "clear_draft", expect: "CLEAR" });
    // The company and user are bound as an HMAC tag, never written in clear.
    expect(state).not.toContain(admin.orgId);
    expect(JSON.stringify(decoded)).not.toContain(admin.orgId);
    expect(JSON.stringify(decoded)).not.toContain(admin.userId);
  });

  it("SE-3. the Worker's code never holds a connection string, and never prints env", () => {
    const sources = import.meta.glob<string>("../src/*.ts", { query: "?raw", import: "default", eager: true });
    for (const [file, code] of Object.entries(sources)) {
      expect(code, file).not.toMatch(/postgres(ql)?:\/\/[^$\s`'"]*:[^@\s]*@/);
      expect(code, file).not.toMatch(/\bDATABASE_URL\b/);
      expect(code, file).not.toMatch(/console\.\w+\([^)]*\benv\b\s*\)/);
      expect(code, file).not.toMatch(/JSON\.stringify\(\s*env\s*\)/);
    }
  });
});
