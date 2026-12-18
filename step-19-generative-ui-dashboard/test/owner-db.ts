import { env } from "cloudflare:workers";
import { Client } from "pg";
import { SHARED_BINDING, type TenantBinding } from "../src/tenant-databases";

/** Step 07: the owner's test string for each tenant database's test twin. */
function ownerUrl(binding: TenantBinding): string {
  return binding === "HYPERDRIVE_ENTERPRISE" ? env.TEST_OWNER_ENTERPRISE_DATABASE_URL : env.TEST_OWNER_DATABASE_URL;
}

/**
 * TEST-ONLY: one connection to the test database as the OWNER role, for work
 * the Worker itself may not do: inserting fixtures, running the seed, reading
 * every company's rows to check a migration, and checking roles and grants.
 *
 * The Worker's own code (src/) never uses this: it reaches the database only
 * through src/db.ts, as the connector role behind Hyperdrive. Keeping the two
 * apart lets the tests prove what the connector can and can't do.
 */
export async function withOwnerDb<T>(fn: (client: Client) => Promise<T>, binding: TenantBinding = SHARED_BINDING): Promise<T> {
  const client = new Client({ connectionString: ownerUrl(binding) });
  client.on("error", (error) => console.error("pg client error (owner, test):", error.message));
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

/** The connector's role name, as created in db/migrations/0005_connector_role.sql. */
export const CONNECTOR_ROLE = "stockroom_connector";

/**
 * Sets the company for the rest of the current transaction (row-level
 * security, migration 0007). Call it after BEGIN; call it again to switch.
 */
export async function setTenant(client: Client, orgId: string): Promise<void> {
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
}

/**
 * The owner, acting for ONE company: BEGIN, set the company, run `fn`, COMMIT
 * (ROLLBACK if it throws). Row-level security is FORCED from 0007, so the
 * owner's reads and writes of business rows see only this company, the same
 * way the Worker's forTenant() does. Use it for every owner query on a table
 * with org_id; catalog checks don't need it.
 */
export async function withOwnerTenant<T>(
  orgId: string,
  fn: (client: Client) => Promise<T>,
  binding: TenantBinding = SHARED_BINDING,
): Promise<T> {
  return withOwnerDb(async (client) => {
    await client.query("BEGIN");
    try {
      await setTenant(client, orgId);
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  }, binding);
}
