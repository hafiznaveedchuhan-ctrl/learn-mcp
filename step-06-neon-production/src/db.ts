import { env } from "cloudflare:workers";
import { Client } from "pg";

/**
 * The ONLY place the Worker talks to Neon Postgres (the business database).
 * D1 stays for sign-in data only (src/auth.ts, src/members.ts).
 *
 * Step 06: the Worker reaches Neon only through Hyperdrive (the HYPERDRIVE
 * binding in wrangler.jsonc), as the least-privilege stockroom_connector role
 * (db/migrations/0005_connector_role.sql). The Worker holds no connection
 * string of its own: Hyperdrive stores it, and gives this Worker a local
 * address that leads to its pool. Hyperdrive's query caching is off.
 *
 * Why still a new Client per call: a Worker may not reuse a socket another
 * request opened. Opening a Client is cheap now, because Hyperdrive keeps the
 * real connections to Neon open in its pool (Cloudflare's node-postgres
 * example does the same).
 *
 * Tools never import pg or this file. From step 06 Phase D the only caller is
 * forTenant() in src/tenant.ts, which wraps each call in a transaction with the
 * company set for row-level security (test/query-check.test.ts enforces this).
 */

/** Opens one Postgres connection through Hyperdrive, runs `fn` with it, and always closes it. */
export async function withDb<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  // Without a listener, an "error" event (for example a dropped connection) is
  // an unhandled error that crashes the whole request. With it, the problem is
  // logged and the query that was running fails normally. Only the message is
  // logged: the error object could carry connection details.
  client.on("error", (error) => console.error("pg client error:", error.message));
  await client.connect();
  try {
    return await fn(client);
  } finally {
    // Close even when a query failed, so no connection is left open.
    await client.end().catch((error: Error) => console.error("pg client end failed:", error.message));
  }
}
