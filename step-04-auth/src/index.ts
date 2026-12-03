import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";
import { requireMcpAuth } from "@better-auth/mcp";
import { AUTH_BASE_PATH, createAuth, mcpResourceUrl, type Auth, type AuthEnv } from "./auth";
import { isAccessTokenJwt, notAnAccessToken, resolveIdentity, toAuthInfo } from "./identity";
import { renderPage } from "./pages";

// Called by create_note and delete_note. It publishes
// notifications/resources/list_changed on the handler's notify controls.
// The handler's event bus lives in this isolate's memory, so only a client
// with an open subscriptions/listen stream on THIS handler can receive it;
// other copies of the Worker never see it. Workers also forbid one request
// from writing to a stream another request opened, so in production the
// notice mostly does not arrive. That is fine for this step: a client that
// misses it simply re-reads resources/list. Reliable fan-out needs shared
// state such as a Durable Object (step 11).
function notesChanged(): void {
  handler.notify.resourcesChanged();
}

// Created once, when the Worker starts. The handler itself holds no request
// state: on every request it calls the factory to build a fresh McpServer.
const handler = createMcpHandler(() => createServer({ notesChanged }), { route: "/mcp" });

// The Better Auth instance and the /mcp guard are configuration plus bindings,
// not user data, so one per isolate is safe: every request still reads D1.
let auth: Auth | undefined;
let protectedMcp: ((request: Request) => Promise<Response>) | undefined;

function getAuth(env: Env): Auth {
  if (!auth) auth = createAuth(readAuthEnv(env));
  return auth;
}

/**
 * /mcp behind the token check. requireMcpAuth (from @better-auth/mcp) verifies
 * the bearer token's signature (our own JWKS, read in-process), issuer, expiry
 * and AUDIENCE: the token must have been minted for exactly <BETTER_AUTH_URL>/mcp.
 * No token or a bad one -> 401 with a WWW-Authenticate header whose
 * resource_metadata points at /.well-known/oauth-protected-resource/mcp, which
 * is how Claude and ChatGPT discover where to sign in.
 * It also requires an `azp` claim; we additionally require the header
 * typ "at+jwt", so no other JWT our keys sign can ever pass as an access token.
 */
function getProtectedMcp(env: Env): (request: Request) => Promise<Response> {
  if (!protectedMcp) {
    const resource = mcpResourceUrl(env);
    const resourceMetadataUrl = new URL("/.well-known/oauth-protected-resource/mcp", env.BETTER_AUTH_URL).href;
    protectedMcp = requireMcpAuth(
      getAuth(env),
      async (request, claims) => {
        // The signature is verified by now, so the token's header can be trusted.
        const token = request.headers.get("authorization")?.replace(/^(Bearer|DPoP)\s+/i, "") ?? "";
        if (!isAccessTokenJwt(token)) return notAnAccessToken(resourceMetadataUrl);

        // Company from the verified token, role from D1 (every request).
        const result = await resolveIdentity(env.AUTH_DB, claims);
        if (!result.ok) return result.response; // 403: no MCP code or tool runs

        return handler.fetch(request, { authInfo: toAuthInfo(token, claims, resource, result.identity) });
      },
      { resource },
    );
  }
  return protectedMcp;
}

// BETTER_AUTH_SECRET is a secret (.dev.vars locally, `wrangler secret put` when
// deployed), so it is not in the generated Env type. Fail with a clear message
// instead of signing anything with an empty secret.
function readAuthEnv(env: Env): AuthEnv {
  const secret = (env as Env & { BETTER_AUTH_SECRET?: string }).BETTER_AUTH_SECRET;
  if (!secret) throw new Error("BETTER_AUTH_SECRET is not set. Add it to .dev.vars locally, or with `wrangler secret put` when deployed.");
  return { AUTH_DB: env.AUTH_DB, BETTER_AUTH_SECRET: secret, BETTER_AUTH_URL: env.BETTER_AUTH_URL };
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);

    // Better Auth: its API (sign-in, OAuth authorize/token/register, organizations)
    // and the discovery documents clients look for:
    //   /.well-known/oauth-protected-resource/mcp          (RFC 9728, served by mcp())
    //   /.well-known/oauth-authorization-server/api/auth   (RFC 8414)
    //   /api/auth/.well-known/openid-configuration         (OpenID Connect)
    if (pathname.startsWith(`${AUTH_BASE_PATH}/`) || pathname.startsWith("/.well-known/")) {
      return getAuth(env).handler(request);
    }

    // The sign-in, company and consent pages the OAuth flow redirects to.
    const pageResponse = request.method === "GET" ? renderPage(pathname) : undefined;
    if (pageResponse) return pageResponse;

    // Every MCP request needs a valid token for this server and a current membership.
    // CORS preflight carries no token, so it goes straight to the MCP handler.
    if (pathname === "/mcp") {
      if (request.method === "OPTIONS") return handler(request, env, ctx);
      return getProtectedMcp(env)(request);
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
