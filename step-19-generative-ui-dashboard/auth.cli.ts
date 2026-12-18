/**
 * Config for Better Auth's CLI ONLY:
 *   npx auth generate --config auth.cli.ts --output migrations/0001_better_auth.sql
 * It is never bundled into the Worker.
 *
 * The CLI runs in Node, where there is no D1 binding. D1 is SQLite, so we hand
 * the CLI an EMPTY in-memory SQLite database (Node's built-in node:sqlite) with
 * exactly the same plugin setup as the Worker (src/auth.ts). The CLI compares
 * it with what the plugins need and writes the full CREATE TABLE schema, which
 * cf d1 migrations apply then applies to D1 as a migration.
 *
 * The secret and URL are throwaway placeholders: generating a schema signs nothing.
 */
import { DatabaseSync } from "node:sqlite";
import { createAuth } from "./src/auth";

export const auth = createAuth(
  {
    // Not used while generating a schema; fails loudly if anything tries.
    AUTH_DB: new Proxy({} as D1Database, {
      get() {
        throw new Error("AUTH_DB is not available in the CLI config");
      },
    }),
    BETTER_AUTH_SECRET: "schema-generation-only-not-a-real-secret",
    BETTER_AUTH_URL: "http://localhost:8787",
  },
  new DatabaseSync(":memory:"),
);
