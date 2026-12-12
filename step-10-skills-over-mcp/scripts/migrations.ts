import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { TENANT_DATABASES } from "../src/tenant-databases.ts";

/**
 * A tiny migration runner for the Neon business database.
 *
 * Migrations are numbered SQL files in db/migrations/ (0001_name.sql,
 * 0002_name.sql, ...). Each one changes the schema ONCE, in order, so every
 * database (step-08-dev, step-10, the test database) ends up identical.
 *
 * Which files ran is recorded in a table, public.schema_migrations: one row
 * per file, with a checksum of its contents. A rerun skips recorded files, and
 * a recorded file whose contents changed is refused: once a migration has run
 * somewhere, you add a new file instead of editing it.
 *
 * Why our own ~100 lines instead of a migration tool: you can read all of it,
 * it needs no extra account or CLI, and the tests run this exact code.
 * D1's migrations/ folder (sign-in data) is separate: cf d1 migrations apply <id> --dir migrations.
 */

/** One migration: its file name (which also sets the order) and its SQL. */
export interface Migration {
  filename: string;
  sql: string;
}

/** The one method the runner needs. A pg Client has it; so can a test double. */
export interface Queryable {
  query<R extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<{ rows: R[] }>;
}

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

/** 0001_create_things.sql: four digits, an underscore, lowercase words. */
const MIGRATION_FILE = /^\d{4}_[a-z0-9_]+\.sql$/;

/** Default table that records applied migrations. */
export const MIGRATIONS_TABLE = "public.schema_migrations";

/**
 * Any fixed number works: all runs use the same one, so if two runs start at
 * once, the second waits until the first has finished.
 */
const ADVISORY_LOCK_ID = 50_505;

/**
 * sha256 of the file with Windows line endings (CRLF) turned into LF first,
 * so the same migration checked out on Windows and on Linux has the same
 * checksum. A file that already uses LF hashes exactly as before, so the
 * checksums already recorded on step-06 and step-06-dev stay valid.
 */
export function checksum(sql: string): string {
  return createHash("sha256").update(sql.replace(/\r\n/g, "\n")).digest("hex");
}

/** Reads db/migrations/*.sql in file-name order. Node only (the CLI and the test setup). */
export async function readMigrationFiles(dir: string): Promise<Migration[]> {
  const names = (await readdir(dir)).filter((name) => name.endsWith(".sql")).sort();
  const migrations: Migration[] = [];
  for (const filename of names) {
    if (!MIGRATION_FILE.test(filename)) {
      throw new Error(`Migration file name "${filename}" must look like 0001_create_things.sql`);
    }
    migrations.push({ filename, sql: await readFile(join(dir, filename), "utf8") });
  }
  return migrations;
}

/**
 * Applies every migration not yet recorded, in file-name order, each in its
 * own transaction together with its record row: a file either runs completely
 * and is recorded, or (on any error) leaves no trace and stops the run.
 *
 * Needs a DIRECT (non-pooled) connection: the advisory lock belongs to one
 * database session, which a transaction-mode pooler does not keep.
 *
 * `table` exists only so the runner's own tests can record into a scratch
 * schema without touching the real public.schema_migrations.
 */
export async function runMigrations(
  client: Queryable,
  migrations: Migration[],
  options: { table?: string; log?: (line: string) => void } = {},
): Promise<MigrationResult> {
  const table = options.table ?? MIGRATIONS_TABLE;
  const log = options.log ?? (() => {});
  // The table name is put into SQL text, so allow only schema.table in lowercase.
  if (!/^[a-z_]+\.[a-z_]+$/.test(table)) throw new Error(`Invalid migrations table name "${table}"`);

  const sorted = [...migrations].sort((a, b) => a.filename.localeCompare(b.filename));
  const result: MigrationResult = { applied: [], skipped: [] };

  await client.query("SELECT pg_advisory_lock($1)", [ADVISORY_LOCK_ID]);
  try {
    await client.query(
      `CREATE TABLE IF NOT EXISTS ${table} (
         filename   text        PRIMARY KEY,
         checksum   text        NOT NULL,
         applied_at timestamptz NOT NULL DEFAULT now()
       )`,
    );
    const { rows } = await client.query<{ filename: string; checksum: string }>(
      `SELECT filename, checksum FROM ${table}`,
    );
    const recorded = new Map(rows.map((row) => [row.filename, row.checksum]));

    for (const migration of sorted) {
      const sum = checksum(migration.sql);
      const recordedSum = recorded.get(migration.filename);
      if (recordedSum !== undefined) {
        if (recordedSum !== sum) {
          throw new Error(
            `${migration.filename} was changed after it was applied. Never edit an applied migration: add a new numbered file instead.`,
          );
        }
        result.skipped.push(migration.filename);
        continue;
      }

      log(`applying ${migration.filename}`);
      await client.query("BEGIN");
      try {
        // No parameters, so pg sends the file as one simple query: several statements are fine.
        await client.query(migration.sql);
        await client.query(`INSERT INTO ${table} (filename, checksum) VALUES ($1, $2)`, [migration.filename, sum]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`${migration.filename} failed and was rolled back: ${message}`);
      }
      result.applied.push(migration.filename);
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [ADVISORY_LOCK_ID]);
  }
  return result;
}

/** The shared test database. step-10, step-08 and step-08-dev use neondb (and stockroom_enterprise). */
export const TEST_DATABASE_NAME = "stockroom_test";

/**
 * The ONLY database names the tests may wipe: one test database per tenant
 * database in src/tenant-databases.ts (step 07: stockroom_test and
 * stockroom_test_enterprise, both on branch step-08-test). Exact names only.
 */
export const TEST_DATABASE_NAMES: readonly string[] = Object.values(TENANT_DATABASES).map((d) => d.testDatabase);

/** Throws unless `name` is one of the test databases. Kept separate so a test can prove it refuses. */
export function assertTestDatabase(name: string): void {
  if (!TEST_DATABASE_NAMES.includes(name)) {
    throw new Error(
      `Refusing to reset database "${name}": tests only ever wipe ${TEST_DATABASE_NAMES.map((n) => `"${n}"`).join(" or ")}. Check TEST_DATABASE_URL in .env.test.`,
    );
  }
}

/**
 * The same server, user, password and options as `url`, but database
 * `database`. Used by migrate-all (the owner's string for each tenant
 * database) and the tests (the test databases). Only the path changes, so the
 * host, sslmode and credentials stay exactly as given. Never printed.
 */
export function databaseUrlFor(url: string, database: string): string {
  if (!/^[a-z][a-z0-9_]*$/.test(database)) throw new Error(`Invalid database name "${database}"`);
  const next = new URL(url);
  next.pathname = `/${database}`;
  return next.toString();
}

/**
 * Wipes a test database so every test run starts from an empty schema and
 * runs all migrations from 0001. Asks the server which database it is FIRST,
 * and refuses anything but the test databases, so a wrong URL can never wipe
 * step-10, step-08 or step-08-dev.
 */
export async function resetTestDatabase(client: Queryable): Promise<void> {
  const { rows } = await client.query<{ name: string }>("SELECT current_database() AS name");
  assertTestDatabase(rows[0]?.name ?? "");
  await client.query(`
    DROP SCHEMA IF EXISTS staging CASCADE;
    DROP SCHEMA IF EXISTS runner_test CASCADE;
    DROP SCHEMA public CASCADE;
    CREATE SCHEMA public;
  `);
}
