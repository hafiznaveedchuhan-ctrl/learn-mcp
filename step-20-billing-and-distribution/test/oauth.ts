/**
 * Test helpers that get REAL access tokens, the same way Claude or ChatGPT do:
 * sign up, register an OAuth client (DCR), authorize with PKCE, consent, and
 * exchange the code for a token minted for https://example.com/mcp.
 *
 * Also helpers that sign arbitrary JWTs with the server's own keys, to prove
 * that a correctly signed token is still refused when its audience, company or
 * token type is wrong.
 *
 * Rate limiting is on (src/auth.ts) and keyed by the client IP, so each
 * simulated client gets its own random cf-connecting-ip, like real users on
 * different networks. A test that wants one IP passes the header itself.
 */
import { env, exports } from "cloudflare:workers";
import { signJWT } from "better-auth/plugins/jwt";
import { createAuth } from "../src/auth";
import { withOwnerTenant } from "./owner-db";

export const BASE = "https://example.com";
export const MCP_URL = `${BASE}/mcp`;
const REDIRECT_URI = "https://client.example/callback";

/**
 * Step 16: what a client like Claude asks for by default: identity plus all
 * three Stockroom scopes. The server's consent hook (src/auth.ts) then grants
 * only what the user's role allows, so a member's token carries read + write.
 */
export const DEFAULT_SCOPE = "openid profile email offline_access stockroom:read stockroom:write stockroom:admin";

export interface Connection {
  token: string;
  userId: string;
  orgId: string;
}

/** A random private IPv4 address, one per simulated client. */
export function randomIp(): string {
  const [a, b, c] = crypto.getRandomValues(new Uint8Array(3));
  return `10.${a}.${b}.${c}`;
}

export function fetchWorker(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has("cf-connecting-ip")) headers.set("cf-connecting-ip", randomIp());
  return exports.default.fetch(new Request(`${BASE}${path}`, { redirect: "manual", ...init, headers }));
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
  return btoa(String.fromCharCode(...array)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64Url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return { verifier, challenge };
}

/** Decodes a JWT payload WITHOUT verifying it: only to read what the server put in. */
export function decodeJwt(token: string): Record<string, unknown> {
  const payload = token.split(".")[1] ?? "";
  return JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
}

async function expectOk(response: Response, step: string): Promise<void> {
  if (!response.ok && (response.status < 300 || response.status >= 400)) {
    throw new Error(`${step} failed: HTTP ${response.status} ${await response.text()}`);
  }
}

export interface SignedUpUser {
  cookie: string;
  userId: string;
  email: string;
}

/** Signs up a new user (which also creates their personal company). Returns their session cookie. */
export async function signUpUser(name: string, password = "correct-horse-battery"): Promise<SignedUpUser> {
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
      client_name: "vitest MCP client",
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
export async function authorize(cookie: string, clientId: string, orgId?: string, scope = DEFAULT_SCOPE): Promise<string> {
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
  const authz = await fetchWorker(`/api/auth/oauth2/authorize?${query}`, { headers: { cookie } });
  let consentUrl = new URL(authz.headers.get("location") ?? "", BASE);

  if (consentUrl.pathname === "/select-company") {
    if (!orgId) throw new Error("authorize: the server asked to pick a company, but the test gave none");
    // Exactly what the /select-company page does: set the active company, then continue.
    const setActive = await fetchWorker("/api/auth/organization/set-active", {
      method: "POST",
      headers: { "content-type": "application/json", cookie, origin: BASE },
      body: JSON.stringify({ organizationId: orgId }),
    });
    await expectOk(setActive, "set-active");
    const next = await fetchWorker("/api/auth/oauth2/continue", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", cookie, origin: BASE },
      body: JSON.stringify({ postLogin: true, oauth_query: consentUrl.search.slice(1) }),
    });
    await expectOk(next, "continue after picking a company");
    const nextBody = (await next.json()) as { url?: string };
    consentUrl = new URL(nextBody.url ?? "", BASE);
  }

  if (consentUrl.pathname !== "/consent") {
    throw new Error(`authorize: expected a redirect to /consent, got ${authz.status} ${consentUrl.href}`);
  }

  // 2. Consent, forwarding the signed query exactly as the consent page does.
  const consent = await fetchWorker("/api/auth/oauth2/consent", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", cookie, origin: BASE },
    body: JSON.stringify({ accept: true, oauth_query: consentUrl.search.slice(1) }),
  });
  await expectOk(consent, "consent");
  const consentBody = (await consent.json()) as { url?: string; redirect_uri?: string };
  const redirect = new URL(consentBody.url ?? consentBody.redirect_uri ?? "");
  const code = redirect.searchParams.get("code");
  if (!code) throw new Error(`consent: no code in ${redirect.href}`);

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
export async function connect(cookie: string, orgId?: string, scope?: string): Promise<Connection> {
  sharedClientId ??= await registerClient();
  const token = await authorize(cookie, sharedClientId, orgId, scope);
  const claims = decodeJwt(token);
  const connection = { token, userId: String(claims.sub), orgId: String(claims.org_id) };
  await givePlan(connection.orgId);
  return connection;
}

/** Companies this test file already gave a plan (one owner query per company, not per connect). */
const planned = new Set<string>();

/**
 * Step 20: every test company starts on the BUSINESS plan (25,000 units, imports
 * and reports), so the tests from earlier steps exercise their tools, not the
 * Free limit. The row is written as the owner, the way Stripe's webhook would
 * leave it, with plan_changed_at at the epoch, so any real plan change in a
 * billing test is newer and wins. No row at all (Free) is tested in
 * test/billing.test.ts by deleting it. Production code has no test default.
 */
export async function givePlan(orgId: string, plan: "free" | "team" | "business" = "business"): Promise<void> {
  if (plan === "business" && planned.has(orgId)) return;
  await withOwnerTenant(orgId, (c) =>
    c.query(
      `INSERT INTO public.company_plans (org_id, plan, status, plan_changed_at)
       SELECT $1, $2::text, 'active', 'epoch'
       ON CONFLICT (org_id) DO UPDATE SET plan = EXCLUDED.plan, status = EXCLUDED.status, updated_at = now()`,
      [orgId, plan],
    ),
  );
  if (plan === "business") planned.add(orgId);
  else planned.delete(orgId);
}

/** Signs up a fresh user and connects them (to their personal company). */
export async function connectNewUser(name: string): Promise<Connection> {
  const user = await signUpUser(name);
  return connect(user.cookie);
}

let testAuth: ReturnType<typeof createAuth> | undefined;

/** A Better Auth instance on the test D1, for server-only admin actions in test setup. */
export function serverAuth(): ReturnType<typeof createAuth> {
  testAuth ??= createAuth({
    AUTH_DB: env.AUTH_DB,
    BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET,
    BETTER_AUTH_URL: env.BETTER_AUTH_URL,
  });
  return testAuth;
}

/** Creates a named company with `userId` as its creator (admin). Returns its id. */
export async function createCompany(userId: string, name: string): Promise<string> {
  const org = await serverAuth().api.createOrganization({
    body: { name, slug: `${name.toLowerCase().replace(/\W+/g, "-")}-${crypto.randomUUID()}`, userId },
  });
  if (!org) throw new Error(`could not create company ${name}`);
  return org.id;
}

/** Adds a user to a company with a role, like an admin adding staff. Returns the member id. */
export async function addMember(orgId: string, userId: string, role: "member" | "admin"): Promise<string> {
  const member = await serverAuth().api.addMember({ body: { organizationId: orgId, userId, role } });
  if (!member) throw new Error("could not add member");
  return member.id;
}

/**
 * Signs a JWT with the server's OWN signing keys, shaped like a real access
 * token (header typ "at+jwt", issuer <BETTER_AUTH_URL>/api/auth). Used only to
 * build tokens that are validly signed but wrong in ONE way a test chooses.
 */
export async function signWithServerKeys(payload: Record<string, unknown>): Promise<string> {
  const context = await serverAuth().$context;
  // signJWT is Better Auth's own signer; it only needs the auth context. The
  // cast is because its first parameter is a full endpoint context type.
  return signJWT({ context } as Parameters<typeof signJWT>[0], {
    options: { jwt: { issuer: `${BASE}/api/auth` } },
    // Step 16: a real token carries the granted scopes, so these do too unless
    // the test sets its own `scope` (the one thing it may want to get wrong).
    payload: { scope: DEFAULT_SCOPE, ...payload },
    header: { typ: "at+jwt" },
  });
}

/**
 * Signs a JWT the way Better Auth's jwt plugin signs SESSION JWTs: same keys,
 * but no typ "at+jwt" header. Even with a perfect audience it must not open /mcp.
 */
export async function signSessionStyleJwt(payload: Record<string, unknown>): Promise<string> {
  const { token } = await serverAuth().api.signJWT({
    body: { payload, overrideOptions: { jwt: { issuer: `${BASE}/api/auth` } } },
  });
  return token;
}
