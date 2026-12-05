/**
 * Runs ONCE in Node before any test file: prepares the Neon test database
 * (branch step-06-test, database stockroom_test) that this test run owns.
 *
 * 1. resetTestDatabase() asks the server which database it is and refuses
 *    anything but stockroom_test, so step-06 and step-06-dev can never be wiped.
 * 2. It drops and recreates the schemas, so every run starts empty.
 * 3. runMigrations() applies db/migrations/*.sql: the very code that migrates
 *    the real branches, so a broken migration fails the tests.
 * 4. It sets this run's random password on the connector role (step 06).
 *
 * Real Postgres, not a mock: a mock can't catch a wrong SQL statement.
 * The connection string comes from .env.test (loaded in vitest.config.ts) and
 * is never printed.
 */
import pg from "pg";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readMigrationFiles, resetTestDatabase, runMigrations } from "../scripts/migrations.ts";

export default async function setup(): Promise<void> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL is not set: create .env.test (see .env.example).");

  const client = new pg.Client({ connectionString: url });
  client.on("error", (error) => console.error("pg client error (test setup):", error.message));
  await client.connect();
  try {
    await resetTestDatabase(client);
    const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "db", "migrations");
    await runMigrations(client, await readMigrationFiles(migrationsDir));

    // 4. Give the connector role (migration 0005) this run's random password,
    //    so the Worker under test can log in through its HYPERDRIVE binding.
    //    ALTER ROLE can't take a $1 parameter, so the database itself quotes the
    //    password with format(%L), and we run the statement it returns. The
    //    statement is sent to the database only, never logged or printed.
    const password = process.env.STOCKROOM_TEST_CONNECTOR_PASSWORD;
    if (!password) throw new Error("vitest.config.ts did not set STOCKROOM_TEST_CONNECTOR_PASSWORD.");
    const { rows } = await client.query<{ sql: string }>(
      "SELECT format('ALTER ROLE stockroom_connector PASSWORD %L', $1::text) AS sql",
      [password],
    );
    await client.query(rows[0]!.sql);
  } finally {
    await client.end().catch(() => {});
  }
}
