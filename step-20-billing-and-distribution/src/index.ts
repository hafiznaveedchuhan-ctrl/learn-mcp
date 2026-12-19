import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";
import { requireMcpAuth } from "@better-auth/mcp";
import { AUTH_BASE_PATH, mcpResourceUrl } from "./auth";
import { getAuth } from "./auth-instance";
import { isAccessTokenJwt, notAnAccessToken, toAuthInfo } from "./identity";
import { newRequestId, resolveTenant } from "./tenant";
import { renderPage } from "./pages";
import { scopeRefusal } from "./scopes";
import { handleImportBatch } from "./import-consumer";
import { handleEventBatch } from "./event-consumer";
import { deployEnvOf, resourceNames } from "./environments";
import { SERVER_VERSION } from "./version";

/** Step 18: every response names the live release (CHANGELOG.md), on a copy so the original headers stay untouched. */
function withVersion(response: Response): Response {
  const copy = new Response(response.body, response);
  copy.headers.set("stockroom-version", SERVER_VERSION);
  return copy;
}

// Step 11: the per-user Durable Object class, exported from the Worker's main
// module so cloudflare.config.ts can declare it (exports.durableObject).
import { handleStripeWebhook } from "./billing";
export { UserState } from "./user-state";
// Step 20: the per-company plan cache and monthly meter (src/company-usage.ts).
export { CompanyUsage } from "./company-usage";
// Step 13: the report Workflow class, declared in cloudflare.config.ts (exports.workflow).
export { SalesReportWorkflow } from "./report-workflow";

// Created once, when the Worker starts. The handler itself holds no request
// state: on every request it calls the factory to build a fresh McpServer.
// Step 16: the factory passes the request's era to the server, so confirmations
// use an elicitation form only where the client can answer one (src/confirm.ts).
const handler = createMcpHandler((context) => createServer({ era: context.era }), { route: "/mcp" });

// The /mcp guard is configuration plus bindings, not user data, so one per
// isolate is safe: every request still reads D1. The Better Auth instance
// lives in src/auth-instance.ts (Phase E), so tools can share it.
let protectedMcp: ((request: Request) => Promise<Response>) | undefined;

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

        // The tenant context, resolved ONCE for this request (src/tenant.ts):
        // company from the verified token; membership, current role and tier
        // from D1, re-checked on every request.
        const result = await resolveTenant(env.AUTH_DB, claims, newRequestId());
        if (!result.ok) return result.response; // 403: no MCP code or tool runs

        // Step 16, guard one (scopes): the token must carry stockroom:read, and a
        // tasks/events/skills method its own scope (src/scopes.ts). Tools are
        // checked by the SDK through each tool's scopeChallenge. 403 before any MCP code.
        const authInfo = toAuthInfo(token, claims, resource, result.tenant);
        const refused = await scopeRefusal(request, authInfo.scopes, resourceMetadataUrl);
        if (refused) {
          // Step 16 (src/audit.ts): the call never reaches a tool, so it gets no
          // audit row; this line records it (ids only, never the token).
          const { orgId, userId, requestId } = result.tenant;
          console.log(JSON.stringify({ audit: "scope_refused", org: orgId, user: userId, request_id: requestId, status: refused.status }));
          return refused;
        }

        // Every tool, resource and prompt handler receives it through authInfo.
        return handler.fetch(request, { authInfo });
      },
      { resource },
    );
  }
  return protectedMcp;
}

/** Every HTTP request, routed by path. fetch() below adds the release header to whatever this returns. */
async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const { pathname } = new URL(request.url);

  // Better Auth: its API (sign-in, OAuth authorize/token/register, organizations)
  // and the discovery documents clients look for:
  //   /.well-known/oauth-protected-resource/mcp          (RFC 9728, served by mcp())
  //   /.well-known/oauth-authorization-server/api/auth   (RFC 8414)
  //   /api/auth/.well-known/openid-configuration         (OpenID Connect)
  if (pathname.startsWith(`${AUTH_BASE_PATH}/`) || pathname.startsWith("/.well-known/")) {
    return getAuth(env).handler(request);
  }

  // The sign-in, company and consent pages the OAuth flow redirects to, and
  // (Phase E) the page where an invited person accepts an invitation.
  const pageResponse = request.method === "GET" ? renderPage(pathname) : undefined;
  if (pageResponse) return pageResponse;

  // Step 20: Stripe's webhook. No token: Stripe proves itself with its
  // signature on the raw body, checked first in src/billing.ts.
  if (pathname === "/stripe/webhook") return handleStripeWebhook(request);

  // Every MCP request needs a valid token for this server and a current membership.
  // CORS preflight carries no token, so it goes straight to the MCP handler.
  if (pathname === "/mcp") {
    if (request.method === "OPTIONS") return handler(request, env, ctx);
    return getProtectedMcp(env)(request);
  }

  return new Response("Not found", { status: 404 });
}

export default {
  async fetch(request, env, ctx) {
    return withVersion(await route(request, env, ctx));
  },

  // The queue CONSUMERS, routed by queue name. Same Worker as /mcp, no request
  // and no token: each message's tenant envelope is re-checked in D1 first.
  //   step 12: order imports and their dead-letter queue (src/import-consumer.ts)
  //   step 15: events and their dead-letter queue (src/event-consumer.ts)
  async queue(batch, env) {
    // Step 18: this environment's queue names, from its DEPLOY_ENV binding.
    const names = resourceNames(deployEnvOf(env));
    if (batch.queue === names.events || batch.queue === names.eventsDlq) await handleEventBatch(batch, env);
    else await handleImportBatch(batch, env);
  },
} satisfies ExportedHandler<Env>;
