import { env } from "cloudflare:workers";
import { Client } from "pg";

/**
 * The ONLY place the Worker talks to Neon Postgres (the business database).
 * D1 stays for sign-in data only (src/auth.ts, src/members.ts).
 *
 * Why a new Client per call and no pool: a Worker may not reuse a socket that
 * another request opened, so a connection kept between requests would fail.
 * Each call opens one connection, runs its queries and closes it. Neon's
 * pooled connection string (the "-pooler" host) absorbs these many short
 * connections; step 6 puts Hyperdrive in front instead.
 *
 * Tools never import pg: they call functions that use withDb().
 */

/**
 * DATABASE_URL is a secret (.dev.vars locally, `wrangler secret put` when
 * deployed), so it is not in the generated Env type. Fail with a clear message
 * instead of connecting to some default database. The value is never logged.
 */
export function databaseUrl(): string {
  const url = (env as Env & { DATABASE_URL?: string }).DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is not set. Add it to .dev.vars locally, or with `wrangler secret put DATABASE_URL` when deployed.");
  }
  return url;
}

/** Opens one Postgres connection, runs `fn` with it, and always closes it. */
export async function withDb<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: databaseUrl() });
  // Without a listener, an "error" event (for example Neon dropping an idle
  // connection) is an unhandled error that crashes the whole request. With it,
  // the problem is logged and the query that was running fails normally.
  // Only the message is logged: the error object could carry connection details.
  client.on("error", (error) => console.error("pg client error:", error.message));
  await client.connect();
  try {
    return await fn(client);
  } finally {
    // Close even when a query failed, so no connection is left open.
    await client.end().catch((error: Error) => console.error("pg client end failed:", error.message));
  }
}
