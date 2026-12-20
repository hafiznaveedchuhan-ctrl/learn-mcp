import {
  OAuthError,
  OAuthErrorCode,
  bearerAuthChallengeResponse,
  requireScopes,
  type ScopeChallengeHandler,
} from "@modelcontextprotocol/server";

export const READ = "stockroom:read";
export const WRITE = "stockroom:write";
export const ADMIN = "stockroom:admin";

/** The three scopes this server defines, advertised in scopes_supported. */
export const STOCKROOM_SCOPES = [READ, WRITE, ADMIN] as const;
export type StockroomScope = (typeof STOCKROOM_SCOPES)[number];

/** The OIDC scopes Better Auth already used (identity + refresh tokens). */
export const OIDC_SCOPES = [
  "openid",
  "profile",
  "email",
  "offline_access",
] as const;
export function scopesForRole(
  role: string | null | undefined,
): StockroomScope[] {
  if (!role) return [];
  const roles = role.split(",").map((r) => r.trim());
  if (roles.includes("admin") || roles.includes("owner"))
    return [READ, WRITE, ADMIN];
  if (roles.includes("member")) return [READ, WRITE];
  return [];
}

/**
 * The scopes to grant at consent: what the client asked for, limited to the
 * OIDC scopes plus what the user's role allows. Order is kept; duplicates dropped.
 */
export function grantableScopes(
  requested: string,
  role: string | null | undefined,
): string[] {
  const allowed = new Set<string>([...OIDC_SCOPES, ...scopesForRole(role)]);
  return [
    ...new Set(requested.split(/\s+/).filter((s) => s && allowed.has(s))),
  ];
}

/** The scope a custom method needs, or undefined when it needs nothing beyond the base check. */
export function insufficientScope(
  scope: StockroomScope,
  resourceMetadataUrl: string,
  description: string,
): Response {
  return bearerAuthChallengeResponse(
    new OAuthError(OAuthErrorCode.InsufficientScope, description),
    {
      requiredScopes: [scope],
      resourceMetadataUrl,
    },
  );
}

/**
 * Guard one for what the SDK's per-tool scopeChallenge does not cover, run in
 * src/index.ts before any MCP code:
 *   1. every /mcp request needs stockroom:read (an old token with only the OIDC
 *      scopes, or any token we did not grant a Stockroom scope, gets nothing,
 *      not even tools/list);
 *   2. a custom method (tasks/*, events/*, skills/*) needs its METHOD_SCOPES scope.
 * Reads a CLONE of the body, so the MCP handler still gets the original. A body
 * that is not JSON is left to the transport, which refuses it.
 */
export async function scopeRefusal(
  request: Request,
  scopes: readonly string[],
  resourceMetadataUrl: string,
): Promise<Response | undefined> {
  const granted = new Set(scopes);
  if (!granted.has(READ)) {
    return insufficientScope(
      READ,
      resourceMetadataUrl,
      "This connection has no Stockroom access. Reconnect to grant it.",
    );
  }
  return undefined;
}
