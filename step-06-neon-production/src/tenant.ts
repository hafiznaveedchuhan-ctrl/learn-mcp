import { withDb } from "./db";
import { requireIdentity, type CallContext } from "./identity";

/**
 * forTenant(): the ONLY place the Worker opens a business transaction
 * (book lessons 19.8 and 19.9).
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
 */

/** What a tool's database code gets: its company, and a way to run fixed SQL inside the transaction. */
export interface TenantDb {
  /** The caller's company, from the verified token. Pass it as $1. */
  readonly orgId: string;
  query<R extends Record<string, unknown> = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<R[]>;
}

export async function forTenant<T>(ctx: CallContext, fn: (db: TenantDb) => Promise<T>): Promise<T> {
  const { orgId } = requireIdentity(ctx);
  return withDb(async (client) => {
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
  });
}
