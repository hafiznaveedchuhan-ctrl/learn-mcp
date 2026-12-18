/**
 * Runs ONCE in Node before any test file: prepares the Neon test databases
 * (branch step-08-test) that this test run owns, one per tenant database in
 * src/tenant-databases.ts: stockroom_test (shared tier) and
 * stockroom_test_enterprise (the dedicated enterprise tier, step 07).
 *
 * For EACH of them:
 * 1. resetTestDatabase() asks the server which database it is and refuses
 *    anything but the test databases, so step-09, step-08 and step-08-dev can never be wiped.
 * 2. It drops and recreates the schemas, so every run starts empty.
 * 3. runMigrations() applies db/migrations/*.sql: the very code that migrates
 *    the real branches, so a broken migration fails the tests.
 * Then:
 * 4. It sets this run's random password on the connector role (step 06). A
 *    role belongs to the whole branch, so one password covers both databases.
 *
 * Real Postgres, not a mock: a mock can't catch a wrong SQL statement.
 * The connection string comes from .env.test (loaded in vitest.config.ts) and
 * is never printed.
 */
import pg from "pg";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TENANT_DATABASES } from "../src/tenant-databases.ts";
import { databaseUrlFor, readMigrationFiles, resetTestDatabase, runMigrations } from "../scripts/migrations.ts";

async function withClient<T>(url: string, label: string, fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  client.on("error", (error) => console.error(`pg client error (test setup, ${label}):`, error.message));
  try {
    await client.connect();
  } catch (error) {
    // The likely cause for the enterprise database: it was not created yet on step-08-test.
    const code = (error as { code?: string }).code ?? "unknown";
    throw new Error(`Could not connect to test database ${label} (SQLSTATE ${code}). Does it exist on branch step-08-test?`);
  }
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

export default async function setup(): Promise<void> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL is not set: create .env.test (see .env.example).");
  const migrations = await readMigrationFiles(join(dirname(fileURLToPath(import.meta.url)), "..", "db", "migrations"));

  // 1-3, for every tenant database's test twin (shared first: its 0005 creates the role).
  for (const { testDatabase } of Object.values(TENANT_DATABASES)) {
    await withClient(databaseUrlFor(url, testDatabase), testDatabase, async (client) => {
      await resetTestDatabase(client);
      await runMigrations(client, migrations);
    });
  }

  // 4. Give the connector role (migration 0005) this run's random password,
  //    so the Worker under test can log in through its Hyperdrive bindings.
  //    ALTER ROLE can't take a $1 parameter, so the database itself quotes the
  //    password with format(%L), and we run the statement it returns. The
  //    statement is sent to the database only, never logged or printed.
  const password = process.env.STOCKROOM_TEST_CONNECTOR_PASSWORD;
  if (!password) throw new Error("vitest.config.ts did not set STOCKROOM_TEST_CONNECTOR_PASSWORD.");
  await withClient(url, "stockroom_test", async (client) => {
    const { rows } = await client.query<{ sql: string }>(
      "SELECT format('ALTER ROLE stockroom_connector PASSWORD %L', $1::text) AS sql",
      [password],
    );
    await client.query(rows[0]!.sql);
  });
}
