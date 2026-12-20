// Test-only OAuth and MCP transport. Fixed staging origin, in-memory credentials.
export const BASE =
  "https://learn-mcp-step-21-staging.hafiznaveedchuhan.workers.dev";
export const MCP_URL = `${BASE}/mcp`;
const REDIRECT_URI = "https://client.example/callback";

/**
 * Step 16: what a client like Claude asks for by default: identity plus all
 * three Stockroom scopes. The server's consent hook (src/auth.ts) then grants
 * only what the user's role allows, so a member's token carries read + write.
 */
export const DEFAULT_SCOPE =
  "openid profile email offline_access stockroom:read stockroom:write stockroom:admin";

export interface Connection {
  token: string;
  userId: string;
  orgId: string;
}

export function fetchWorker(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  return fetch(
    new Request(`${BASE}${path}`, { redirect: "manual", ...init, headers }),
  );
}

/** Keeps the name=value part of each Set-Cookie, like a browser would. */
function cookiesFrom(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

function base64Url(bytes: ArrayBuffer | Uint8Array): string {
  const array = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return btoa(String.fromCharCode(...array))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64Url(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
  );
  return { verifier, challenge };
}

/** Decodes a JWT payload WITHOUT verifying it: only to read what the server put in. */
export function decodeJwt(token: string): Record<string, unknown> {
  const payload = token.split(".")[1] ?? "";
  return JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
}

async function expectOk(response: Response, step: string): Promise<void> {
  if (!response.ok && (response.status < 300 || response.status >= 400)) {
    throw new Error(`${step} failed: HTTP ${response.status}`);
  }
}

export interface SignedUpUser {
  cookie: string;
  userId: string;
  email: string;
}

/** Signs up a new user (which also creates their personal company). Returns their session cookie. */
export async function signUpUser(
  name: string,
  password = crypto.randomUUID() + crypto.randomUUID(),
): Promise<SignedUpUser> {
  const email = `${name.toLowerCase().replace(/\W+/g, "-")}-${crypto.randomUUID()}@example.com`;
  const response = await fetchWorker("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ email, name, password }),
  });
  await expectOk(response, "sign-up");
  const body = (await response.json()) as { user: { id: string } };
  return { cookie: cookiesFrom(response), userId: body.user.id, email };
}

/** Registers a public OAuth client with Dynamic Client Registration, like an MCP client without CIMD. */
export async function registerClient(): Promise<string> {
  const response = await fetchWorker("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Step 21 staging probe",
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  await expectOk(response, "client registration");
  const body = (await response.json()) as { client_id: string };
  return body.client_id;
}

/**
 * Runs authorize -> (company picker) -> consent -> token for a signed-in user and
 * returns the access token. `orgId` is the company to pick when the user has 2+.
 */
export async function authorize(
  cookie: string,
  clientId: string,
  orgId?: string,
  scope = DEFAULT_SCOPE,
): Promise<string> {
  const { verifier, challenge } = await pkce();
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope,
    state: crypto.randomUUID(),
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: MCP_URL,
  });

  // 1. Authorize. A user with one company goes straight to the consent page;
  //    a user with 2+ companies is sent to the company picker first.
  const authz = await fetchWorker(`/api/auth/oauth2/authorize?${query}`, {
    headers: { cookie, accept: "text/html" },
  });
  const reply =
    authz.status === 200 && authz.headers.get("content-type")?.includes("json")
      ? ((await authz.json()) as { url?: string; redirect_uri?: string })
      : {};
  let consentUrl = new URL(
    authz.headers.get("location") ?? reply.url ?? reply.redirect_uri ?? "",
    BASE,
  );
  if (!["/consent", "/select-company"].includes(consentUrl.pathname))
    console.log(
      "Unexpected authorization response",
      authz.status,
      authz.headers.get("content-type"),
      consentUrl.pathname === "/sign-in" ? "sign-in" : "other",
      Object.keys(reply),
    );

  if (consentUrl.pathname === "/select-company") {
    if (!orgId)
      throw new Error(
        "authorize: the server asked to pick a company, but the test gave none",
      );
    // Exactly what the /select-company page does: set the active company, then continue.
    const setActive = await fetchWorker("/api/auth/organization/set-active", {
      method: "POST",
      headers: { "content-type": "application/json", cookie, origin: BASE },
      body: JSON.stringify({ organizationId: orgId }),
    });
    await expectOk(setActive, "set-active");
    const next = await fetchWorker("/api/auth/oauth2/continue", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        cookie,
        origin: BASE,
      },
      body: JSON.stringify({
        postLogin: true,
        oauth_query: consentUrl.search.slice(1),
      }),
    });
    await expectOk(next, "continue after picking a company");
    const nextBody = (await next.json()) as { url?: string };
    consentUrl = new URL(nextBody.url ?? "", BASE);
  }

  if (consentUrl.pathname !== "/consent") {
    throw new Error(
      `authorize: expected a redirect to /consent, got ${authz.status}`,
    );
  }

  // 2. Consent, forwarding the signed query exactly as the consent page does.
  const consent = await fetchWorker("/api/auth/oauth2/consent", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      cookie,
      origin: BASE,
    },
    body: JSON.stringify({
      accept: true,
      oauth_query: consentUrl.search.slice(1),
    }),
  });
  await expectOk(consent, "consent");
  const consentBody = (await consent.json()) as {
    url?: string;
    redirect_uri?: string;
  };
  const redirect = new URL(consentBody.url ?? consentBody.redirect_uri ?? "");
  const code = redirect.searchParams.get("code");
  if (!code) throw new Error(`consent: no code`);

  // 3. Exchange the code (with the PKCE verifier) for an access token for /mcp.
  const token = await fetchWorker("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      client_id: clientId,
      code_verifier: verifier,
      resource: MCP_URL,
    }),
  });
  await expectOk(token, "token exchange");
  const tokenBody = (await token.json()) as { access_token: string };
  return tokenBody.access_token;
}

let sharedClientId: string | undefined;

/**
 * Connects a signed-in user like an MCP client would, optionally picking a
 * company and (step 16) asking for a narrower `scope` than DEFAULT_SCOPE.
 */
export async function connect(
  cookie: string,
  orgId?: string,
  scope?: string,
): Promise<Connection> {
  sharedClientId ??= await registerClient();
  const token = await authorize(cookie, sharedClientId, orgId, scope);
  const claims = decodeJwt(token);
  const connection = {
    token,
    userId: String(claims.sub),
    orgId: String(claims.org_id),
  };

  return connection;
}

export async function connectNewUser(name: string): Promise<Connection> {
  const user = await signUpUser(name);
  return connect(user.cookie);
}

const PROTOCOL_VERSION = "2026-07-28";

export interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
}

export interface RpcResult<R> {
  status: number;
  result?: R;
  error?: { code: number; message: string; data?: unknown };
}

/**
 * One stateless MCP request with a bearer token. Returns the HTTP status and the JSON-RPC result or error.
 * Step 14: `clientCapabilities` is what the client declares in THIS request's _meta (for example the
 * Tasks extension and elicitation); empty by default, like a client with no optional features.
 */
export async function mcpRequest<R>(
  token: string,
  method: string,
  params: Record<string, unknown>,
  name?: string,
  clientCapabilities: Record<string, unknown> = {},
): Promise<RpcResult<R>> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": PROTOCOL_VERSION,
    "Mcp-Method": method,
    Authorization: `Bearer ${token}`,
  };
  if (name) headers["Mcp-Name"] = name;
  const response = await fetch(MCP_URL, {
    redirect: "error",
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientCapabilities": clientCapabilities,
          "io.modelcontextprotocol/clientInfo": {
            name: "vitest",
            version: "1.0.0",
          },
        },
      },
    }),
  });
  const text = await response.text();
  const json = (response.headers.get("content-type") ?? "").includes(
    "text/event-stream",
  )
    ? text
        .split("\n")
        .find((line) => line.startsWith("data:"))
        ?.slice("data:".length)
    : text;
  const body = JSON.parse(json || "{}") as {
    result?: R;
    error?: { code: number; message: string; data?: unknown };
  };
  return { status: response.status, result: body.result, error: body.error };
}

/** tools/call for one tool. */
export const callTool = (
  token: string,
  tool: string,
  args: Record<string, unknown> = {},
) =>
  mcpRequest<ToolResult>(
    token,
    "tools/call",
    { name: tool, arguments: args },
    tool,
  );
