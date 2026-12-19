/**
 * Who is calling: the token-side helpers around the tenant context.
 *
 * The tenant context itself ({ orgId, userId, role, tier, requestId }) is
 * resolved ONCE per request by resolveTenant() in src/tenant.ts, the tenant
 * module: company from the verified token, membership, current role and tier
 * from D1. This file carries it to the handlers (toAuthInfo) and is the one
 * way they read it back (requireIdentity).
 */
import type { AuthInfo } from "@modelcontextprotocol/server";
import type { TenantContext } from "./tenant";
/** The verified access-token claims (a JWT payload). */
type JWTPayload = { sub?: string; exp?: number; [claim: string]: unknown };

export type { Role, Tier, TenantContext } from "./tenant";

/** Builds the AuthInfo the MCP handler passes to every tool, resource and prompt callback. */
export function toAuthInfo(token: string, claims: JWTPayload, resource: string, identity: TenantContext): AuthInfo {
  const scope = typeof claims.scope === "string" ? claims.scope : "";
  const clientId = typeof claims.azp === "string" ? claims.azp : typeof claims.client_id === "string" ? claims.client_id : "unknown";
  return {
    token,
    clientId,
    scopes: scope.split(" ").filter(Boolean),
    ...(typeof claims.exp === "number" ? { expiresAt: claims.exp } : {}),
    resource: new URL(resource),
    extra: { identity },
  };
}

/**
 * Step 12: the context for BACKGROUND work (the queue consumer), built only
 * from a tenant context that resolveEnvelope() (src/tenant.ts) just re-checked
 * in D1. It carries no token: nothing here can be sent anywhere. It lets the
 * consumer use forTenant(), tenantLog() and requireIdentity() unchanged, so
 * background writes go through the same one transaction and row-level
 * security as tool calls.
 */
export function backgroundContext(identity: TenantContext): CallContext {
  return { http: { authInfo: { token: "", clientId: "queue-consumer", scopes: [], extra: { identity } } } };
}

/** What tool, resource and prompt callbacks receive as their context (the part we need). */
export interface CallContext {
  http?: { authInfo?: AuthInfo };
}

/**
 * The one way tools read who is calling. Throws if there is no identity, which
 * can only happen if a request reached the MCP handler without passing the
 * token check in src/index.ts: fail closed rather than act for nobody.
 */
export function requireIdentity(ctx: CallContext): TenantContext {
  const identity = ctx.http?.authInfo?.extra?.identity as TenantContext | undefined;
  if (!identity) throw new Error("No verified identity on this request");
  return identity;
}

/**
 * True when the token's protected header says it is an OAuth access token
 * (`typ: at+jwt`, RFC 9068). Call this only AFTER the signature is verified, so
 * the header is trusted. Our signing keys also sign other JWTs (for example
 * session JWTs from Better Auth's jwt plugin); this makes sure none of those
 * can ever be used on /mcp, even if one had the right audience.
 */
export function isAccessTokenJwt(token: string): boolean {
  try {
    const header = JSON.parse(atob((token.split(".")[0] ?? "").replace(/-/g, "+").replace(/_/g, "/"))) as { typ?: unknown };
    const typ = typeof header.typ === "string" ? header.typ.toLowerCase() : "";
    return typ === "at+jwt" || typ === "application/at+jwt";
  } catch {
    return false;
  }
}

/** 401 in the same shape as the token check's own, so clients know to sign in again. */
export function notAnAccessToken(resourceMetadataUrl: string): Response {
  return Response.json(
    { error: "invalid_token", error_description: "not an OAuth access token" },
    {
      status: 401,
      headers: {
        "WWW-Authenticate": `Bearer error="invalid_token", error_description="not an OAuth access token", resource_metadata="${resourceMetadataUrl}"`,
      },
    },
  );
}
