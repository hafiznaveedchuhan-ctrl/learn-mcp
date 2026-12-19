/**
 * Step 16 (README prompt 3, SECURITY.md R6): scopes per tool, granted by role
 * at consent, and the 403 scope challenge. Guard one is the token's scope
 * (src/scopes.ts); guard two, the role in D1, is proved still to hold (S8).
 */
import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { METHOD_SCOPES, TOOL_SCOPES } from "../src/scopes";
import { callTool, mcpRequest } from "./mcp-client";
import {
  BASE,
  MCP_URL,
  addMember,
  authorize,
  connect,
  connectNewUser,
  decodeJwt,
  registerClient,
  signUpUser,
  signWithServerKeys,
  type Connection,
} from "./oauth";

const METADATA_URL = `${BASE}/.well-known/oauth-protected-resource/mcp`;

/** One raw JSON-RPC POST to /mcp, so the test can read the HTTP status and headers. */
function rawMcp(token: string, method: string, params: Record<string, unknown>, name?: string): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2026-07-28",
    "Mcp-Method": method,
    Authorization: `Bearer ${token}`,
  };
  if (name) headers["Mcp-Name"] = name;
  return exports.default.fetch(MCP_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
        },
      },
    }),
  });
}

const scopesOf = (token: string): string[] => String(decodeJwt(token).scope ?? "").split(" ").filter(Boolean);

/** Asserts a 403 scope challenge that names exactly `scope` and where to re-authorize. */
function expectScopeChallenge(response: Response, scope: string): void {
  expect(response.status).toBe(403);
  const header = response.headers.get("www-authenticate") ?? "";
  expect(header).toMatch(/^Bearer /);
  expect(header).toContain('error="insufficient_scope"');
  expect(header).toContain(`scope="${scope}"`);
  expect(header).toContain(`resource_metadata="${METADATA_URL}"`);
}

/** Connects a fresh user through a NEW client (so consent is asked again) with a chosen scope. */
async function connectWithScope(name: string, scope: string): Promise<Connection> {
  const user = await signUpUser(name);
  const token = await authorize(user.cookie, await registerClient(), undefined, scope);
  const claims = decodeJwt(token);
  return { token, userId: String(claims.sub), orgId: String(claims.org_id) };
}

let admin: Connection; // creator of their company: role admin
let member: Connection; // a member (not admin) of admin's company
let readOnly: Connection; // asked only for stockroom:read
let noStockroom: Connection; // asked only for the OIDC scopes

beforeAll(async () => {
  admin = await connectNewUser("Scope Admin");
  const memberUser = await signUpUser("Scope Member");
  await addMember(admin.orgId, memberUser.userId, "member");
  // The member now has two companies (their personal one, where they are
  // admin, and this one): pick this one, and ask for ALL three scopes.
  member = await connect(memberUser.cookie, admin.orgId);
  readOnly = await connectWithScope("Scope Reader", "openid profile email offline_access stockroom:read");
  noStockroom = await connectWithScope("Scope Nobody", "openid profile email offline_access");
});

describe("the scope table", () => {
  it("S1. every registered tool has exactly one scope, and nothing in the table is unregistered", async () => {
    const listed = await mcpRequest<{ tools: Array<{ name: string }> }>(admin.token, "tools/list", {});
    expect(listed.status).toBe(200);
    const registered = listed.result!.tools.map((t) => t.name).sort();
    expect(registered).toEqual(Object.keys(TOOL_SCOPES).sort());
    expect(registered).toHaveLength(33); // step 19: + 3 dashboard tools; step 20: + get_my_plan, upgrade_plan
    // The custom methods the server answers are all in the method table.
    for (const method of ["tasks/get", "tasks/update", "tasks/cancel", "events/list", "events/poll", "events/stream", "events/subscribe", "events/unsubscribe"]) {
      expect(METHOD_SCOPES[method], method).toBeDefined();
    }
  });
});

describe("consent grants scopes by role", () => {
  it("S2. an admin's token carries read, write and admin", () => {
    expect(scopesOf(admin.token)).toEqual(expect.arrayContaining(["stockroom:read", "stockroom:write", "stockroom:admin"]));
  });

  it("S3. a member asked for all three, but their token carries only read and write", () => {
    const scopes = scopesOf(member.token);
    expect(scopes).toEqual(expect.arrayContaining(["stockroom:read", "stockroom:write"]));
    expect(scopes).not.toContain("stockroom:admin");
  });

  it("S9. the protected-resource metadata advertises the three scopes", async () => {
    const response = await exports.default.fetch(METADATA_URL);
    const metadata = (await response.json()) as { scopes_supported?: string[] };
    expect(metadata.scopes_supported).toEqual(expect.arrayContaining(["stockroom:read", "stockroom:write", "stockroom:admin"]));
  });
});

describe("the 403 scope challenge (guard one)", () => {
  it("S4. a read-only token can read, and a write tool answers 403 naming stockroom:write", async () => {
    expect(scopesOf(readOnly.token)).toEqual(expect.arrayContaining(["stockroom:read"]));
    expect(scopesOf(readOnly.token)).not.toContain("stockroom:write");

    const read = await rawMcp(readOnly.token, "tools/call", { name: "list_company_members", arguments: {} }, "list_company_members");
    expect(read.status).toBe(200);

    const write = await rawMcp(
      readOnly.token,
      "tools/call",
      { name: "create_order", arguments: { customer_email: "x@example.com", items: [{ sku: "X", quantity: 1 }] } },
      "create_order",
    );
    expectScopeChallenge(write, "stockroom:write");
  });

  it("S5. a member calling an admin tool gets 403 naming stockroom:admin, before any tool code runs", async () => {
    const response = await rawMcp(member.token, "tools/call", { name: "remove_member", arguments: { email: "someone@example.com" } }, "remove_member");
    expectScopeChallenge(response, "stockroom:admin");
  });

  it("S6. a token without any Stockroom scope gets nothing, not even tools/list", async () => {
    expect(scopesOf(noStockroom.token).some((s) => s.startsWith("stockroom:"))).toBe(false);
    expectScopeChallenge(await rawMcp(noStockroom.token, "tools/list", {}), "stockroom:read");
  });

  it("S7. custom methods are scoped too: a read-only token can't cancel a task or subscribe to events", async () => {
    expectScopeChallenge(await rawMcp(readOnly.token, "tasks/cancel", { taskId: crypto.randomUUID() }), "stockroom:write");
    expectScopeChallenge(
      await rawMcp(readOnly.token, "events/subscribe", { name: "order.created", delivery: { mode: "poll" } }),
      "stockroom:write",
    );
    // Reading events is allowed with read.
    expect((await rawMcp(readOnly.token, "events/list", {})).status).toBe(200);
  });
});

describe("two guards (book 18.4)", () => {
  it("S8. a validly signed token that CLAIMS admin for a member is still refused by the role check in D1", async () => {
    const claims = decodeJwt(member.token);
    const forged = await signWithServerKeys({
      sub: claims.sub,
      org_id: claims.org_id,
      azp: claims.azp,
      aud: MCP_URL,
      scope: "openid stockroom:read stockroom:write stockroom:admin",
    });
    // Guard one passes (the scope is there), so the call reaches the tool...
    const result = await callTool(forged, "remove_member", { email: "someone@example.com" });
    expect(result.status).toBe(200);
    // ...and guard two, the member's real role in D1, refuses it.
    expect(result.result?.isError).toBe(true);
    expect(result.result?.content[0]?.text ?? "").toMatch(/admin/i);
  });
});
