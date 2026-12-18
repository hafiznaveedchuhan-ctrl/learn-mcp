import { withDb } from "./db";
import { ORG_CLAIM } from "./auth";
import { requireIdentity, type CallContext } from "./identity";
import { withSpan } from "./tracing";
import { TENANT_DATABASES, toTenantBinding, type TenantBinding } from "./tenant-databases";

/**
 * THE TENANT MODULE (step 07, README prompt 3; TENANCY.md).
 *
 * Everything about "which company is this request for" lives here:
 *
 * 1. resolveTenant(): once per /mcp request (src/index.ts), turns the VERIFIED
 *    token into a TenantContext { orgId, userId, role, tier, requestId }.
 *    - orgId comes only from the token's org_id claim (picked at connect time);
 *    - membership and the CURRENT role are read from D1 on every request, so a
 *      removed member or a demoted admin loses access on the next call;
 *    - tier comes from D1's tenant table (migrations/0003). No row = refused.
 *    The context reaches every tool, resource and prompt handler through
 *    authInfo.extra, and handlers read it with requireIdentity(ctx).
 *
 * 2. forTenant(): the ONLY place the Worker opens a business transaction.
 *
 * 3. Tenant-scoped names, for everything the server stores or sends:
 *    tenantKey() for KV keys and caches, tenantObjectName() for Durable
 *    Objects, TenantEnvelope for queue messages, Workflow params, tasks and
 *    events, and tenantLog() for log lines. Each starts with the company.
 *
 * Membership decides WHICH company's data a call may touch; the role decides
 * WHAT the call may do there. No tool input can choose either.
 */

// ---------------------------------------------------------------------------
// 1. The tenant context
// ---------------------------------------------------------------------------

export type Role = "member" | "admin";

/** shared: the shared tables with row-level security. enterprise: the company's own Neon database. */
export type Tier = "shared" | "enterprise";

export interface TenantContext {
  /** The company, from the verified token only. */
  readonly orgId: string;
  /** The signed-in user (the token's sub). */
  readonly userId: string;
  /** The user's CURRENT role in that company, read from D1 on this request. */
  readonly role: Role;
  /** The company's isolation tier, read from D1 on this request. */
  readonly tier: Tier;
  /**
   * The Hyperdrive binding of the company's database, from its tenant row,
   * checked against src/tenant-databases.ts. Only forTenant() reads it: tools
   * never know which tier or database they use.
   */
  readonly database: TenantBinding;
  /** A fresh id for this one request, carried into envelopes and logs. */
  readonly requestId: string;
}

/** The verified access-token claims (a JWT payload). */
type JWTPayload = { sub?: string; exp?: number; [claim: string]: unknown };

export type TenantResult = { ok: true; tenant: TenantContext } | { ok: false; response: Response };

/**
 * Resolves the tenant for one request, or a 403 response that stops it before
 * any MCP code or tool runs. ONE D1 query: membership, current role and tier.
 *
 * `route` is a TEST SEAM (step 07, Phase F): the cross-tenant suite passes a
 * planted router that ignores the tier (test/tenancy/planted-router.ts) to
 * prove its detector catches that bug. Production can never choose it: the
 * only caller, src/index.ts, passes three arguments, so the default (the real
 * routeFor) is always used, and no flag, header, claim or stored value can set
 * a parameter. test/tenancy/planted-router.test.ts fails if src/ ever passes a
 * fourth argument or imports test code.
 */
export async function resolveTenant(
  db: D1Database,
  claims: JWTPayload,
  requestId: string,
  route: (tier: Tier | undefined, storedBinding: string | null) => TenantBinding | undefined = routeFor,
): Promise<TenantResult> {
  const userId = typeof claims.sub === "string" ? claims.sub : undefined;
  const orgClaim = claims[ORG_CLAIM];
  const orgId = typeof orgClaim === "string" && orgClaim.length > 0 ? orgClaim : undefined;

  if (!userId || !orgId) {
    return refuse("This token is not bound to a company. Reconnect the app and choose a company.");
  }

  const found = await lookupMembership(db, orgId, userId, route);
  if (!found.ok) {
    return refuse(
      found.problem === "not-a-member"
        ? "You are not a member of the company this connection is for. Reconnect and choose one of your companies."
        : "This company is not set up on this server yet. Ask the server's operator.",
    );
  }
  return { ok: true, tenant: { orgId, userId, role: found.role, tier: found.tier, database: found.database, requestId } };
}

type Membership =
  | { ok: true; role: Role; tier: Tier; database: TenantBinding }
  | { ok: false; problem: "not-a-member" | "not-set-up" };

/**
 * THE one membership check (D1): is this user a member of this company RIGHT
 * NOW, with which role, and which database does the company route to. Used by
 * resolveTenant (every /mcp request) and resolveEnvelope (every queue message,
 * step 12), so both apply exactly the same rules.
 */
async function lookupMembership(
  db: D1Database,
  orgId: string,
  userId: string,
  route: (tier: Tier | undefined, storedBinding: string | null) => TenantBinding | undefined,
): Promise<Membership> {
  const row = await db
    .prepare(
      `SELECT m.role AS role, t.tier AS tier, t.databaseBinding AS binding
         FROM member m
         LEFT JOIN tenant t ON t.organizationId = m.organizationId
        WHERE m.organizationId = ? AND m.userId = ?`,
    )
    .bind(orgId, userId)
    .first<{ role: string; tier: string | null; binding: string | null }>();

  if (!row) return { ok: false, problem: "not-a-member" };
  const tier = toTier(row.tier);
  const database = route(tier, row.binding);
  // Fail closed: a company with no tenant row, an unknown tier, or a binding
  // that is not on the list for its tier is never quietly sent anywhere.
  if (!tier || !database) return { ok: false, problem: "not-set-up" };
  return { ok: true, role: toRole(row.role), tier, database };
}

export type EnvelopeResult =
  | { ok: true; tenant: TenantContext }
  | {
      ok: false;
      reason: string;
      /**
       * The company's database, from its tenant row alone (no membership), so the
       * consumer can still MARK the import refused. Never used to write orders.
       * Missing when the company itself isn't set up: then nothing is written at all.
       */
      companyDatabase?: { tier: Tier; database: TenantBinding };
    };

/**
 * Step 12: the tenant context for BACKGROUND work (a queue message), from its
 * tenant envelope. There is no token here, so the envelope's company and user
 * are only a claim about who started the work: membership, CURRENT role and
 * tier are re-read from D1 right now, exactly as resolveTenant does for a
 * request (authority at run time, AGENTS.md). Someone removed since the work
 * started gets { ok: false } and the caller writes nothing.
 */
export async function resolveEnvelope(db: D1Database, envelope: TenantEnvelope): Promise<EnvelopeResult> {
  const found = await lookupMembership(db, envelope.orgId, envelope.userId, routeFor);
  if (!found.ok) {
    if (found.problem === "not-set-up") return { ok: false, reason: "the company is not set up on this server" };
    const row = await db
      .prepare("SELECT tier, databaseBinding AS binding FROM tenant WHERE organizationId = ?")
      .bind(envelope.orgId)
      .first<{ tier: string | null; binding: string | null }>();
    const tier = toTier(row?.tier ?? null);
    const database = routeFor(tier, row?.binding ?? null);
    return {
      ok: false,
      reason: "the person who started it is no longer a member of the company",
      ...(tier && database ? { companyDatabase: { tier, database } } : {}),
    };
  }
  return {
    ok: true,
    tenant: {
      orgId: envelope.orgId,
      userId: envelope.userId,
      role: found.role,
      tier: found.tier,
      database: found.database,
      requestId: envelope.requestId,
    },
  };
}

/**
 * Step 15: the SERVICE identity background event delivery runs under. An event
 * is a fact about the company (an order was saved), not an action by one
 * person, so delivering it must not depend on whether the person who caused it
 * is still a member. It runs with no person behind it, under this fixed name
 * (it shows in every log line and can never be a real user id) and the least
 * role, "member" (book lesson 20.14). Each SUBSCRIBER is still re-checked in
 * D1 with resolveEnvelope before anything is sent to them.
 */
export const EVENTS_SERVICE_USER = "service:events";

/**
 * Step 15: the company context for the events service: only the company's tier
 * and database from its tenant row (routed by routeFor, like every request).
 * undefined when the company isn't set up: then nothing is read or sent.
 */
export async function resolveServiceContext(db: D1Database, orgId: string, requestId: string): Promise<TenantContext | undefined> {
  const row = await db
    .prepare("SELECT tier, databaseBinding AS binding FROM tenant WHERE organizationId = ?")
    .bind(orgId)
    .first<{ tier: string | null; binding: string | null }>();
  const tier = toTier(row?.tier ?? null);
  const database = routeFor(tier, row?.binding ?? null);
  if (!tier || !database) return undefined;
  return { orgId, userId: EVENTS_SERVICE_USER, role: "member", tier, database, requestId };
}

/**
 * THE TENANT ROUTER's rule: the binding stored for the company must be on the
 * list in src/tenant-databases.ts AND be listed for the company's tier. So a
 * shared company can never be sent to a dedicated database, an enterprise
 * company can never be sent to the shared tables, and no stored value can open
 * a binding that is not on the list.
 */
export function routeFor(tier: Tier | undefined, storedBinding: string | null): TenantBinding | undefined {
  const binding = toTenantBinding(storedBinding);
  if (!tier || !binding) return undefined;
  return TENANT_DATABASES[binding].tier === tier ? binding : undefined;
}

/**
 * Better Auth stores roles as text (it allows comma-separated multiple roles).
 * Only an exact "admin" is admin; everything else is treated as the least
 * privileged role, so an unexpected value never grants more rights.
 */
function toRole(stored: string): Role {
  return stored.split(",").map((r) => r.trim()).includes("admin") ? "admin" : "member";
}

/** Only the two known tiers; anything else (or no row) is "not set up". */
function toTier(stored: string | null): Tier | undefined {
  return stored === "shared" || stored === "enterprise" ? stored : undefined;
}

/** A fresh request id: one per /mcp request, never reused. */
export function newRequestId(): string {
  return crypto.randomUUID();
}

/** JSON-RPC style 403, so MCP clients can show the message. */
function refuse(message: string): TenantResult {
  return {
    ok: false,
    response: Response.json(
      { jsonrpc: "2.0", id: null, error: { code: -32003, message: `Forbidden: ${message}` } },
      { status: 403 },
    ),
  };
}

// ---------------------------------------------------------------------------
// 2. Tenant-scoped names (used by every later step)
// ---------------------------------------------------------------------------

/**
 * A KV key (or cache key) that starts with the company:
 *   tenantKey(ctx, "settings")  ->  "org:<orgId>:settings"
 * Two companies can never share an entry. A part may not be empty or contain
 * ":", so no part can pretend to be another company's prefix.
 */
export function tenantKey(ctx: CallContext, ...parts: string[]): string {
  const { orgId } = requireIdentity(ctx);
  if (parts.length === 0) throw new Error("tenantKey needs at least one part after the company");
  for (const part of parts) {
    if (part.length === 0 || part.includes(":")) {
      throw new Error("tenantKey parts must be non-empty and must not contain ':'");
    }
  }
  return ["org", orgId, ...parts].join(":");
}

/**
 * A Durable Object name for this user in this company (step 11 on):
 *   "org:<orgId>:user:<userId>"
 * Built only from the verified context, never from tool input.
 */
export function tenantObjectName(ctx: CallContext): string {
  const { orgId, userId } = requireIdentity(ctx);
  return `org:${orgId}:user:${userId}`;
}

/**
 * What every queue message, Workflow run, task and event carries (steps 12 to
 * 15). The handler re-checks the user's CURRENT membership and role before each
 * consequential action, because rights can change after the work started.
 */
export interface TenantEnvelope {
  readonly orgId: string;
  readonly userId: string;
  readonly requestId: string;
}

/** The envelope for work started by this request, copied from the verified context only. */
export function newEnvelope(ctx: CallContext): TenantEnvelope {
  const { orgId, userId, requestId } = requireIdentity(ctx);
  return Object.freeze({ orgId, userId, requestId });
}

/**
 * Writes one log line that starts with the company: "org:<orgId> <message>".
 * The message must never contain row values or error details (book lesson
 * 19.10): callers pass fixed text and codes only.
 */
export function tenantLog(ctx: CallContext, message: string): void {
  const { orgId } = requireIdentity(ctx);
  console.error(`org:${orgId} ${message}`);
}

// ---------------------------------------------------------------------------
// 3. forTenant(): the one business transaction
// ---------------------------------------------------------------------------

/*
 * forTenant() (book lessons 19.8 and 19.9):
 *
 *   BEGIN
 *   SELECT set_config('app.tenant_id', $1, true)   -- $1 = the company from the VERIFIED token
 *   ... the tool's queries (fn) ...
 *   COMMIT, or ROLLBACK if anything threw
 *
 * Row-level security (db/migrations/0007_row_level_security.sql) lets each
 * query see and write only rows whose org_id equals app.tenant_id. The
 * setting is transaction-local (`true`), so it ends with COMMIT or ROLLBACK
 * and can never carry over to the next request that reuses Hyperdrive's
 * pooled connection. A query run anywhere else has no company set and sees
 * nothing: it fails closed.
 *
 * The company is a parameter ($1), never pasted into the SQL text, and it
 * comes only from requireIdentity(ctx): no tool argument can choose it.
 *
 * The queries still say WHERE org_id = $1 (src/queries.ts) as well: defence
 * in depth. If a policy were ever dropped, the filter still holds; if a
 * filter were ever forgotten, the policy still holds.
 *
 * Step 07, the tenant router: the company's database (ctx.database, set by
 * resolveTenant from its tenant row and checked by routeFor) picks the
 * Hyperdrive binding. The SAME code runs on both tiers, including the company
 * being set for row-level security: in a dedicated database RLS is a second
 * guard. Tools call forTenant(ctx, fn) and never learn which tier they used.
 */

/** What a tool's database code gets: its company, and a way to run fixed SQL inside the transaction. */
export interface TenantDb {
  /** The caller's company, from the verified token. Pass it as $1. */
  readonly orgId: string;
  query<R extends Record<string, unknown> = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<R[]>;
}

export async function forTenant<T>(ctx: CallContext, fn: (db: TenantDb) => Promise<T>): Promise<T> {
  const { orgId, database } = requireIdentity(ctx);
  // Fail closed: a context without a checked database never falls back to the shared one.
  if (toTenantBinding(database) === undefined) throw new Error("No tenant database on this request");
  // Step 17: one span per tenant transaction (connect, BEGIN, set_config, the
  // tool's queries, COMMIT), so a trace shows how long the database part took.
  return withSpan("db.transaction", { "stockroom.org_id": orgId, "db.binding": toTenantBinding(database) }, () => withDb(async (client) => {
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      const db: TenantDb = {
        orgId,
        query: async <R extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
          (await client.query<R>(sql, params)).rows,
      };
      const result = await fn(db);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      // Undo everything this call wrote (create_order's header and lines).
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  }, database));
}
