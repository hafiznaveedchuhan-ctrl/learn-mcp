/**
 * Step 16: OAuth scopes, the FIRST of two guards on every tool (book 18.7, 18.4).
 *
 * One table says which scope each tool and each custom method needs. The token
 * carries the scopes the user consented to (src/auth.ts narrows them by role at
 * consent), and the check runs BEFORE any tool code:
 *   - tools: the SDK's requireScopes() as each tool's scopeChallenge, answered by
 *     the transport with HTTP 403 + WWW-Authenticate: Bearer error="insufficient_scope";
 *   - tasks/* and events/* (custom methods the SDK does not route through
 *     scopeChallenge): methodScopeChallenge() in src/index.ts, same 403.
 * requireScopes only checks the token's scope claim. It does NOT know the user's
 * role, which can change after the token was issued, so the role check in D1
 * (requireRole and friends) stays as the second, independent guard.
 */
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
export const OIDC_SCOPES = ["openid", "profile", "email", "offline_access"] as const;

/**
 * Every tool and the ONE scope it needs. A guard test (test/scopes.test.ts)
 * fails if a registered tool is missing here, so a new tool can't ship unscoped.
 * Scopes are cumulative at consent (admin implies write implies read), so one
 * scope per tool is enough.
 */
export const TOOL_SCOPES = {
  // Read: look, never change.
  describe_schema: READ,
  answer_business_question: READ,
  compare_designs: READ,
  list_orders: READ,
  get_sales_summary: READ,
  open_order_form: READ, // only shows a form; submitting it calls create_order (write)
  list_company_members: READ,
  list_my_companies: READ,
  get_company_settings: READ,
  search_sales_policy: READ,
  find_products: READ,
  view_draft: READ,
  get_import_status: READ,
  get_report_status: READ,
  list_recent_events: READ,
  show_sales_dashboard: READ, // step 19: the dashboard tools only read
  compare_periods: READ,
  get_sales_forecast: READ,
  get_my_plan: READ, // step 20: plan and usage, never a checkout
  // Write: a member's everyday changes.
  create_order: WRITE,
  add_to_draft: WRITE,
  clear_draft: WRITE,
  submit_draft: WRITE,
  start_sales_report: WRITE,
  generate_sales_report: WRITE,
  // Admin: company-wide or hard-to-undo changes.
  update_company_settings: ADMIN,
  update_company_playbook: ADMIN,
  invite_member: ADMIN,
  remove_member: ADMIN,
  add_policy_document: ADMIN,
  bulk_import_orders: ADMIN,
  approve_report: ADMIN,
  upgrade_plan: ADMIN, // step 20: opens Stripe Checkout for the company (owners and admins)
} as const satisfies Record<string, StockroomScope>;

export type ToolName = keyof typeof TOOL_SCOPES;

/** The custom JSON-RPC methods (Tasks and Events extensions) and their scope. */
export const METHOD_SCOPES: Readonly<Record<string, StockroomScope>> = {
  "tasks/get": READ,
  "tasks/update": WRITE,
  "tasks/cancel": WRITE,
  "events/list": READ,
  "events/poll": READ,
  "events/stream": READ,
  "events/subscribe": WRITE,
  "events/unsubscribe": WRITE,
  // Skills over MCP (SDK extension, src/skills.ts): reading skills.
  "skills/list": READ,
  "skills/get": READ,
};

/** The scopeChallenge for one tool: the SDK's requireScopes with the table's scope. */
export function toolScope(name: ToolName): ScopeChallengeHandler {
  return requireScopes(TOOL_SCOPES[name]);
}

/**
 * The same for a widget tool (registerAppTool). ext-apps passes the config on to
 * registerTool unchanged at run time, but its TypeScript type has no
 * scopeChallenge field, so it is spread in rather than written as a property.
 */
export function appToolScope(name: ToolName): { scopeChallenge: ScopeChallengeHandler } {
  return { scopeChallenge: toolScope(name) };
}

/** The scopeChallenge for resources (widgets, skills): reading needs stockroom:read. */
export const readScope: ScopeChallengeHandler = requireScopes(READ);

/** For a widget resource (registerAppResource): spread in, for the same typing reason as appToolScope. */
export const readScopeConfig: { scopeChallenge: ScopeChallengeHandler } = { scopeChallenge: readScope };

/**
 * The stockroom scopes a role may be granted at consent. Better Auth roles can
 * be a comma-separated list; owner counts as admin.
 */
export function scopesForRole(role: string | null | undefined): StockroomScope[] {
  if (!role) return [];
  const roles = role.split(",").map((r) => r.trim());
  if (roles.includes("admin") || roles.includes("owner")) return [READ, WRITE, ADMIN];
  if (roles.includes("member")) return [READ, WRITE];
  return [];
}

/**
 * The scopes to grant at consent: what the client asked for, limited to the
 * OIDC scopes plus what the user's role allows. Order is kept; duplicates dropped.
 */
export function grantableScopes(requested: string, role: string | null | undefined): string[] {
  const allowed = new Set<string>([...OIDC_SCOPES, ...scopesForRole(role)]);
  return [...new Set(requested.split(/\s+/).filter((s) => s && allowed.has(s)))];
}

/** The scope a custom method needs, or undefined when it needs nothing beyond the base check. */
export function methodScope(method: unknown): StockroomScope | undefined {
  return typeof method === "string" ? METHOD_SCOPES[method] : undefined;
}

/**
 * The 403 for a missing scope, in exactly the SDK's shape (the same helper the
 * transport uses for tools): WWW-Authenticate: Bearer error="insufficient_scope",
 * scope="<the one scope needed>", resource_metadata="<where to re-authorize>".
 * Only the scope needed is named, never the whole catalogue (MCP best practices,
 * scope minimization).
 */
export function insufficientScope(scope: StockroomScope, resourceMetadataUrl: string, description: string): Response {
  return bearerAuthChallengeResponse(new OAuthError(OAuthErrorCode.InsufficientScope, description), {
    requiredScopes: [scope],
    resourceMetadataUrl,
  });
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
export async function scopeRefusal(request: Request, scopes: readonly string[], resourceMetadataUrl: string): Promise<Response | undefined> {
  const granted = new Set(scopes);
  if (!granted.has(READ)) {
    return insufficientScope(READ, resourceMetadataUrl, "This connection has no Stockroom access. Reconnect to grant it.");
  }
  if (request.method !== "POST") return undefined;
  let body: unknown;
  try {
    body = await request.clone().json();
  } catch {
    return undefined;
  }
  for (const message of Array.isArray(body) ? body : [body]) {
    const method = typeof message === "object" && message !== null ? (message as { method?: unknown }).method : undefined;
    const needed = methodScope(method);
    if (needed && !granted.has(needed)) {
      return insufficientScope(needed, resourceMetadataUrl, `${String(method)} needs the ${needed} scope.`);
    }
  }
  return undefined;
}
