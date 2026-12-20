import { env } from "cloudflare:workers";
import { Client } from "pg";
import { ORG_CLAIM } from "./auth";
export type Role = "staff" | "manager";
export type Tier = "shared";
export interface TenantContext {
  orgId: string;
  userId: string;
  role: Role;
  requestId: string;
  tier: Tier;
}
export const newRequestId = () => crypto.randomUUID();
export async function resolveTenant(
  db: D1Database,
  claims: Record<string, unknown>,
  requestId: string,
) {
  const orgId = claims[ORG_CLAIM],
    userId = claims.sub;
  const deny = {
    ok: false as const,
    response: Response.json(
      { error: { code: 403, message: "Reconnect with a current membership" } },
      { status: 403 },
    ),
  };
  if (typeof orgId !== "string" || typeof userId !== "string") return deny;
  const row = await db
    .prepare(
      "SELECT m.role FROM member m JOIN tenant t ON t.organizationId=m.organizationId WHERE m.organizationId=? AND m.userId=? AND t.tier='shared'",
    )
    .bind(orgId, userId)
    .first<{ role: string }>();
  const role =
    row?.role === "member"
      ? "staff"
      : row?.role === "admin" || row?.role === "owner"
        ? "manager"
        : null;
  if (!role) return deny;
  const tenant: TenantContext = {
    orgId,
    userId,
    role,
    requestId,
    tier: "shared",
  };
  return { ok: true as const, tenant };
}
export type Query = <T extends Record<string, unknown>>(
  sql: string,
  values?: unknown[],
) => Promise<T[]>;
export async function forTenant<T>(
  who: TenantContext,
  run: (q: Query) => Promise<T>,
) {
  const client = new Client({
    connectionString: env.HYPERDRIVE.connectionString,
    connectionTimeoutMillis: 8000,
  });
  let closing = false;
  client.on("error", () => {
    if (!closing) console.error("Inventory connection interrupted");
  });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL search_path=inventory,pg_catalog");
    await client.query(
      "SELECT set_config('app.tenant_id',$1,true),set_config('app.actor',$2,true)",
      [who.orgId, who.userId],
    );
    const value = await run(
      async <R extends Record<string, unknown>>(
        sql: string,
        args?: unknown[],
      ) => (await client.query<R>(sql, args)).rows,
    );
    await client.query("COMMIT");
    return value;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    closing = true;
    await client.end();
  }
}
