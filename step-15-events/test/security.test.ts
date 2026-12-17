/**
 * Security review (README prompt 8): token type, redirect URIs, PKCE,
 * rate limiting, CORS and cookies. The CIMD fetcher's redirect tests are in
 * test/tenancy.test.ts ("8. ...").
 */
import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import {
  BASE,
  MCP_URL,
  connectNewUser,
  decodeJwt,
  fetchWorker,
  randomIp,
  registerClient,
  signSessionStyleJwt,
  signUpUser,
  signWithServerKeys,
  type Connection,
} from "./oauth";

const REGISTERED_REDIRECT = "https://client.example/callback";
const EVIL_ORIGIN = "https://evil.example";

/** A harmless authorized call (step 05 has no notes tools any more). */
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

let rosa: Connection;

beforeAll(async () => {
  rosa = await connectNewUser("Security Rosa");
});

describe("token type", () => {
  it("refuses a JWT signed with our keys that is not an access token (no typ at+jwt), even with the right audience", async () => {
    const azp = decodeJwt(rosa.token).azp;
    const claims = { sub: rosa.userId, org_id: rosa.orgId, azp, aud: MCP_URL };

    // Control: the same claims as an access token are accepted.
    expect((await listMembers(await signWithServerKeys(claims))).status).toBe(200);

    const sessionStyle = await listMembers(await signSessionStyleJwt(claims));
    expect(sessionStyle.status).toBe(401);
    expect(sessionStyle.headers.get("www-authenticate")).toContain("resource_metadata=");
  });

  it("the real access token carries typ at+jwt", () => {
    const header = JSON.parse(atob(rosa.token.split(".")[0]!.replace(/-/g, "+").replace(/_/g, "/")));
    expect(String(header.typ).toLowerCase()).toBe("at+jwt");
  });
});

describe("authorize: redirect URIs and PKCE", () => {
  let cookie: string;
  let clientId: string;

  beforeAll(async () => {
    cookie = (await signUpUser("Redirect Tester")).cookie;
    clientId = await registerClient();
  });

  function authorize(overrides: Record<string, string | undefined>): Promise<Response> {
    const params: Record<string, string | undefined> = {
      response_type: "code",
      client_id: clientId,
      redirect_uri: REGISTERED_REDIRECT,
      scope: "openid offline_access",
      state: "s1",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      code_challenge_method: "S256",
      resource: MCP_URL,
      ...overrides,
    };
    const query = new URLSearchParams(
      Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined),
    );
    return fetchWorker(`/api/auth/oauth2/authorize?${query}`, { headers: { cookie } });
  }

  for (const redirect of ["https://evil.example/callback", `${REGISTERED_REDIRECT}/extra`, `${REGISTERED_REDIRECT}?x=1`]) {
    it(`never redirects to an unregistered redirect_uri (${redirect})`, async () => {
      const response = await authorize({ redirect_uri: redirect });
      const location = response.headers.get("location") ?? "";
      expect(location.startsWith(redirect)).toBe(false);
      expect(location).not.toContain("code=");
    });
  }

  it("refuses a request without a PKCE code_challenge", async () => {
    const response = await authorize({ code_challenge: undefined, code_challenge_method: undefined });
    const location = new URL(response.headers.get("location") ?? "", BASE);
    expect(location.searchParams.get("error")).toBe("invalid_request");
    expect(location.searchParams.get("code")).toBeNull();
  });

  it("refuses the plain PKCE method (only S256)", async () => {
    const response = await authorize({ code_challenge_method: "plain" });
    const location = new URL(response.headers.get("location") ?? "", BASE);
    expect(location.searchParams.get("code")).toBeNull();
    expect(response.status === 400 || location.searchParams.get("error") === "invalid_request").toBe(true);
  });
});

describe("rate limiting", () => {
  it("blocks the 4th sign-in attempt from one IP within 10 seconds (429)", async () => {
    const ip = randomIp();
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      const response = await fetchWorker("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": ip },
        body: JSON.stringify({ email: "nobody@example.com", password: "wrong-password-123" }),
      });
      statuses.push(response.status);
    }
    expect(statuses.slice(0, 3).every((s) => s !== 429)).toBe(true);
    expect(statuses[3]).toBe(429);
  });
});

describe("CORS", () => {
  it("/mcp preflight allows any origin but never with credentials", async () => {
    const response = await exports.default.fetch(MCP_URL, {
      method: "OPTIONS",
      headers: { origin: EVIL_ORIGIN, "access-control-request-method": "POST" },
    });
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("access-control-allow-credentials")).toBeNull();
  });

  for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-authorization-server/api/auth", "/api/auth/get-session"]) {
    it(`${path} never allows a foreign origin with credentials`, async () => {
      const response = await fetchWorker(path, { headers: { origin: EVIL_ORIGIN } });
      const allowOrigin = response.headers.get("access-control-allow-origin");
      const allowCredentials = response.headers.get("access-control-allow-credentials");
      expect(allowOrigin === EVIL_ORIGIN && allowCredentials === "true").toBe(false);
      expect(allowOrigin === "*" && allowCredentials === "true").toBe(false);
    });
  }

  it("refuses a sign-in POST sent from a foreign origin", async () => {
    const signIn = (origin: string) =>
      fetchWorker("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({ email: "nobody@example.com", password: "wrong-password-123" }),
      });
    // Control: from our own origin the same request is processed (wrong password -> 401).
    expect((await signIn(BASE)).status).toBe(401);
    expect((await signIn(EVIL_ORIGIN)).status).toBe(403);
  });
});

describe("cookies", () => {
  it("the session cookie is __Secure-, Secure, HttpOnly and SameSite=Lax on an https URL", async () => {
    const email = `cookie-${crypto.randomUUID()}@example.com`;
    const response = await fetchWorker("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE },
      body: JSON.stringify({ email, name: "Cookie Check", password: "correct-horse-battery" }),
    });
    expect(response.status).toBe(200);
    const session = response.headers.getSetCookie().find((c) => c.includes("session_token="));
    expect(session).toBeDefined();
    expect(session).toMatch(/^__Secure-/);
    expect(session).toMatch(/;\s*Secure/i);
    expect(session).toMatch(/;\s*HttpOnly/i);
    expect(session).toMatch(/;\s*SameSite=Lax/i);
  });
});
