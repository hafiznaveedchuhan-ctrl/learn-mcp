import { env } from "cloudflare:workers";
import { Client } from "pg";

/**
 * TEST-ONLY: one connection to the test database as the OWNER role, for work
 * the Worker itself may not do: inserting fixtures, running the seed, reading
 * every company's rows to check a migration, and checking roles and grants.
 *
 * The Worker's own code (src/) never uses this: it reaches the database only
 * through src/db.ts, as the connector role behind Hyperdrive. Keeping the two
 * apart lets the tests prove what the connector can and can't do.
 */
export async function withOwnerDb<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: env.TEST_OWNER_DATABASE_URL });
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
