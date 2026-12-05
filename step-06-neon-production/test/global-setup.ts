/**
 * Runs ONCE in Node before any test file: prepares the Neon test database
 * (branch step-06-test, database stockroom_test) that this test run owns.
 *
 * 1. resetTestDatabase() asks the server which database it is and refuses
 *    anything but stockroom_test, so step-06 and step-06-dev can never be wiped.
 * 2. It drops and recreates the schemas, so every run starts empty.
 * 3. runMigrations() applies db/migrations/*.sql: the very code that migrates
 *    the real branches, so a broken migration fails the tests.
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
  } finally {
    await client.end().catch(() => {});
  }
}
