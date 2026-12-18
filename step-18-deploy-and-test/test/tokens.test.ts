/**
 * Step 16 (README prompt 3, SECURITY.md R5 and R14): every token is checked for
 * signature, issuer, audience, expiry and type, and no user token ever leaves
 * the server. The wrong-audience and not-an-access-token cases are in
 * test/auth.test.ts and test/security.test.ts; this file adds the rest.
 */
import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { BASE, MCP_URL, connectNewUser, decodeJwt, fetchWorker, signWithServerKeys, type Connection } from "./oauth";

/** A harmless read through /mcp with the given bearer token. */
function listMembers(token: string): Promise<Response> {
  return exports.default.fetch(MCP_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": "list_company_members",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "list_company_members",
        arguments: {},
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
        },
      },
    }),
  });
}

/** A 401 that tells the client where to sign in again (RFC 9728). */
function expect401(response: Response): void {
  expect(response.status).toBe(401);
  expect(response.headers.get("www-authenticate") ?? "").toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);
}

let rosa: Connection;
let base: Record<string, unknown>;

beforeAll(async () => {
  rosa = await connectNewUser("Tokens Rosa");
  const claims = decodeJwt(rosa.token);
  base = { sub: rosa.userId, org_id: rosa.orgId, azp: claims.azp, aud: MCP_URL, scope: claims.scope };
});

describe("token checks on /mcp", () => {
  it("T1. control: the same claims, freshly signed, are accepted", async () => {
    expect((await listMembers(await signWithServerKeys(base))).status).toBe(200);
  });

  it("T2. an expired token is refused with 401, even though its signature, issuer and audience are right", async () => {
    const now = Math.floor(Date.now() / 1000);
    const expired = await signWithServerKeys({ ...base, iat: now - 7200, exp: now - 3600 });
    expect401(await listMembers(expired));
  });

  it("T3. a token from another issuer is refused with 401, even when signed with our keys", async () => {
    const otherIssuer = await signWithServerKeys({ ...base, iss: "https://evil.example/api/auth" });
    expect401(await listMembers(otherIssuer));
  });

  it("T4. a token whose signature was tampered with is refused with 401", async () => {
    const [header, payload, signature] = rosa.token.split(".");
    const flipped = signature!.slice(0, -2) + (signature!.endsWith("AA") ? "BB" : "AA");
    expect401(await listMembers(`${header}.${payload}.${flipped}`));
  });

  it("T5. no token at all gets 401 with the discovery pointer", async () => {
    expect401(await exports.default.fetch(MCP_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }));
  });
});

describe("no token passthrough (MCP: the server MUST NOT pass on the token it received)", () => {
  const sources = import.meta.glob<string>("../src/*.ts", { query: "?raw", import: "default", eager: true });

  it("T6. only src/index.ts reads the incoming Authorization header, to verify it", () => {
    const readers = Object.entries(sources)
      .filter(([, code]) => /headers\.get\(\s*["'`]authorization["'`]\s*\)/i.test(code))
      .map(([file]) => file);
    expect(readers).toEqual(["../src/index.ts"]);
  });

  it("T7. no source builds a Bearer header from a variable or reads the token back out of authInfo", () => {
    for (const [file, code] of Object.entries(sources)) {
      expect(code, file).not.toMatch(/["'`]Bearer \$\{/);
      expect(code, file).not.toMatch(/authInfo\??\.token\b/);
    }
  });
});

describe("our sign-in pages can't be framed (clickjacking)", () => {
  for (const path of ["/sign-in", "/consent"]) {
    it(`T8. ${path} sends X-Frame-Options DENY and frame-ancestors 'none'`, async () => {
      const response = await fetchWorker(path);
      expect(response.headers.get("x-frame-options")).toBe("DENY");
      expect(response.headers.get("content-security-policy") ?? "").toContain("frame-ancestors 'none'");
    });
  }
});
