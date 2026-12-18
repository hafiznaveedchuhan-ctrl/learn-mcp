import { env } from "cloudflare:workers";
import { Client } from "pg";
import { SHARED_BINDING, type TenantBinding } from "./tenant-databases";

/**
 * The ONLY place the Worker talks to Neon Postgres (the business databases).
 * D1 stays for sign-in and account data only (src/auth.ts, src/members.ts,
 * src/tenant.ts resolveTenant).
 *
 * The Worker reaches Neon only through Hyperdrive, as the least-privilege
 * stockroom_connector role (db/migrations/0005_connector_role.sql). It holds no
 * connection string of its own: each Hyperdrive config stores one, and gives
 * this Worker a local address that leads to its pool. Query caching is off.
 *
 * Step 07: there is one Hyperdrive binding per tenant database
 * (src/tenant-databases.ts): HYPERDRIVE for the shared tables, and one per
 * dedicated enterprise database. The tenant router in forTenant() (src/tenant.ts)
 * picks the binding from the company's tenant row; tools never choose it.
 *
 * Why still a new Client per call: a Worker may not reuse a socket another
 * request opened. Opening a Client is cheap, because Hyperdrive keeps the real
 * connections to Neon open in its pool (Cloudflare's node-postgres example does
 * the same).
 *
 * Tools never import pg or this file. The only caller is forTenant()
 * (test/query-check.test.ts enforces this).
 */

/**
 * Opens one Postgres connection through the given Hyperdrive binding (the
 * shared one by default), runs `fn` with it, and always closes it.
 */
export async function withDb<T>(fn: (client: Client) => Promise<T>, binding: TenantBinding = SHARED_BINDING): Promise<T> {
  const client = new Client({ connectionString: env[binding].connectionString });
  // Without a listener, an "error" event (for example a dropped connection) is
  // an unhandled error that crashes the whole request. With it, the problem is
  // logged and the query that was running fails normally. Only the binding
  // name and the message are logged: the error object could carry connection details.
  client.on("error", (error) => console.error(`pg client error (${binding}):`, error.message));
  await client.connect();
  try {
    return await fn(client);
  } finally {
    // Close even when a query failed, so no connection is left open.
    await client.end().catch((error: Error) => console.error(`pg client end failed (${binding}):`, error.message));
  }
}
