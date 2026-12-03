/**
 * Who is calling: turns a VERIFIED access token into the identity tools use.
 *
 * - userId comes from the token's `sub`.
 * - orgId comes from the token's `org_id` claim: the company the user chose when
 *   they connected. Never from a tool argument.
 * - role is NOT taken from the token. It is read from the D1 `member` table on
 *   every request, so a removal or demotion takes effect on the next call.
 *
 * If org_id is missing, or the user is not (or no longer) a member of that
 * company, the request is refused with 403 before any MCP code or tool runs.
 */
import type { AuthInfo } from "@modelcontextprotocol/server";
/** The verified access-token claims (a JWT payload). */
type JWTPayload = { sub?: string; exp?: number; [claim: string]: unknown };
import { ORG_CLAIM } from "./auth";

export type Role = "member" | "admin";

export interface Identity {
  userId: string;
  orgId: string;
  role: Role;
}

export type IdentityResult = { ok: true; identity: Identity } | { ok: false; response: Response };

/** Looks up the caller's company membership. Returns a 403 response if there is none. */
export async function resolveIdentity(db: D1Database, claims: JWTPayload): Promise<IdentityResult> {
  const userId = typeof claims.sub === "string" ? claims.sub : undefined;
  const orgClaim = claims[ORG_CLAIM];
  const orgId = typeof orgClaim === "string" && orgClaim.length > 0 ? orgClaim : undefined;

  if (!userId || !orgId) {
    return refuse("This token is not bound to a company. Reconnect the app and choose a company.");
  }

  const member = await db
    .prepare("SELECT role FROM member WHERE organizationId = ? AND userId = ?")
    .bind(orgId, userId)
    .first<{ role: string }>();

  if (!member) {
    return refuse("You are not a member of the company this connection is for. Reconnect and choose one of your companies.");
  }

  return { ok: true, identity: { userId, orgId, role: toRole(member.role) } };
}

/**
 * Better Auth stores roles as text (it allows comma-separated multiple roles).
 * Only an exact "admin" is admin; everything else is treated as the least
 * privileged role, so an unexpected value never grants more rights.
 */
function toRole(stored: string): Role {
  return stored.split(",").map((r) => r.trim()).includes("admin") ? "admin" : "member";
}

/** JSON-RPC style 403, so MCP clients can show the message. */
function forbidden(message: string): Response {
  return Response.json(
    { jsonrpc: "2.0", id: null, error: { code: -32003, message: `Forbidden: ${message}` } },
    { status: 403 },
  );
}

/** Builds the AuthInfo the MCP handler passes to every tool, resource and prompt callback. */
export function toAuthInfo(token: string, claims: JWTPayload, resource: string, identity: Identity): AuthInfo {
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

/** What tool, resource and prompt callbacks receive as their context (the part we need). */
export interface CallContext {
  http?: { authInfo?: AuthInfo };
}

/**
 * The one way tools read who is calling. Throws if there is no identity, which
 * can only happen if a request reached the MCP handler without passing the
 * token check in src/index.ts: fail closed rather than act for nobody.
 */
export function requireIdentity(ctx: CallContext): Identity {
  const identity = ctx.http?.authInfo?.extra?.identity as Identity | undefined;
  if (!identity) throw new Error("No verified identity on this request");
  return identity;
}

function refuse(message: string): IdentityResult {
  return { ok: false, response: forbidden(message) };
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
