import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { BASE, MCP_URL, connectNewUser, decodeJwt, signWithServerKeys, type Connection } from "./oauth";

const PROTOCOL_VERSION = "2026-07-28";

/** One stateless MCP tools/call request, with an optional bearer token. */
function mcpCall(token: string | undefined, tool: string, args: Record<string, unknown>): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": PROTOCOL_VERSION,
    "Mcp-Method": "tools/call",
    "Mcp-Name": tool,
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return exports.default.fetch(MCP_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: tool,
        arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
        },
      },
    }),
  });
}

/**
 * Proves a refused call ran no tool: the 403 body is our JSON-RPC "Forbidden"
 * error (src/identity.ts), with no tool result in it. (Up to step 04 this also
 * counted KV notes; step 05 has no notes, and every tool is read-only.)
 */
async function expectForbiddenWithoutResult(response: Response): Promise<void> {
  expect(response.status).toBe(403);
  const body = (await response.json()) as { error?: { code: number }; result?: unknown };
  expect(body.error?.code).toBe(-32003);
  expect(body.result).toBeUndefined();
}

let rosa: Connection;

beforeAll(async () => {
  rosa = await connectNewUser("Rosa");
});

describe("sign-in through the real OAuth flow", () => {
  it("issues a JWT for exactly this server's /mcp, carrying the user and their company", () => {
    const claims = decodeJwt(rosa.token);
    // aud lists this MCP server (plus Better Auth's own userinfo endpoint, because of "openid").
    expect(claims.aud).toContain(MCP_URL);
    expect(claims.iss).toBe(`${BASE}/api/auth`);
    expect(claims.sub).toBe(rosa.userId);
    expect(typeof claims.org_id).toBe("string");
    expect(claims.azp).toBeTruthy();
  });

  it("lets a valid token through to the tools", async () => {
    const response = await mcpCall(rosa.token, "list_company_members", {});
    expect(response.status).toBe(200);
  });
});

describe("/mcp protection", () => {
  // Plan test 1
  it("returns 401 with discovery info when there is no token", async () => {
    const response = await mcpCall(undefined, "list_company_members", {});
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      `resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
    );
  });

  // Plan test 4
  it("returns 401 for a token signed with our keys but minted for another audience", async () => {
    const claims = decodeJwt(rosa.token);
    // Step 16: Rosa's real granted scopes (an "openid"-only token now gets a 403
    // scope challenge first), so the audience is the ONE thing that differs.
    const base = { sub: rosa.userId, org_id: rosa.orgId, azp: claims.azp, scope: claims.scope };

    // Control: the same kind of token with the right audience is accepted.
    const rightAudience = await signWithServerKeys({ ...base, aud: MCP_URL });
    expect((await mcpCall(rightAudience, "list_company_members", {})).status).toBe(200);

    const wrongAudience = await signWithServerKeys({ ...base, aud: "https://other-server.example/mcp" });
    const response = await mcpCall(wrongAudience, "list_company_members", {});
    expect(response.status).toBe(401);
  });

  it("returns 403 and runs no tool when the token has no company", async () => {
    const claims = decodeJwt(rosa.token);
    const noCompany = await signWithServerKeys({ sub: rosa.userId, azp: claims.azp, aud: MCP_URL });
    const response = await mcpCall(noCompany, "list_company_members", {});

    await expectForbiddenWithoutResult(response);
  });

  it("returns 403 and runs no tool when the user is not a member of the token's company", async () => {
    const ben = await connectNewUser("Ben"); // Ben has his own company; Rosa is not in it
    const claims = decodeJwt(rosa.token);
    const otherCompany = await signWithServerKeys({ sub: rosa.userId, org_id: ben.orgId, azp: claims.azp, aud: MCP_URL });
    const response = await mcpCall(otherCompany, "list_company_members", {});

    await expectForbiddenWithoutResult(response);
  });
});

describe("discovery metadata", () => {
  // Plan test 2
  it("serves protected-resource metadata for /mcp", async () => {
    const response = await exports.default.fetch(`${BASE}/.well-known/oauth-protected-resource/mcp`);
    expect(response.status).toBe(200);
    const metadata = (await response.json()) as { resource: string; authorization_servers: string[] };
    expect(metadata.resource).toBe(MCP_URL);
    expect(metadata.authorization_servers).toEqual([`${BASE}/api/auth`]);
  });

  // Plan test 3
  it("serves authorization-server metadata that prefers CIMD and keeps DCR as a fallback", async () => {
    const response = await exports.default.fetch(`${BASE}/.well-known/oauth-authorization-server/api/auth`);
    expect(response.status).toBe(200);
    const metadata = (await response.json()) as Record<string, unknown>;
    expect(metadata.issuer).toBe(`${BASE}/api/auth`);
    expect(metadata.client_id_metadata_document_supported).toBe(true);
    // Claude only picks CIMD when public clients ("none") are also advertised.
    expect(metadata.token_endpoint_auth_methods_supported).toContain("none");
    expect(metadata.registration_endpoint).toBe(`${BASE}/api/auth/oauth2/register`);
    expect(metadata.code_challenge_methods_supported).toEqual(["S256"]);
  });
});
