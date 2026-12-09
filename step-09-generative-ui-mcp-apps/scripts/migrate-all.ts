/**
 * Applies db/migrations/*.sql to EVERY tenant database on one Neon branch:
 * each database listed in src/tenant-databases.ts (step 07: neondb for the
 * shared tier, stockroom_enterprise for the dedicated enterprise tier). So no
 * tenant database is ever left a migration behind (practice question 6).
 *
 *   npm run db:migrate-all:dev       -> branch step-08-dev  (owner string from .env.dev)
 *   npm run db:migrate-all:step-09   -> branch step-09      (owner string from .env.step-09)
 *
 * The owner's DIRECT string (from the git-ignored env file) is reused for each
 * database with only the database name changed. It is never printed: only the
 * branch label, each database's name as the SERVER reports it, and what ran.
 * The command line carries no secret, so running it through npm is safe.
 *
 * It stops at the first failure and says which databases are done. The runner
 * is idempotent (applied files are skipped, by checksum), so after fixing the
 * problem you simply run it again.
 */
import pg from "pg";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TENANT_DATABASES } from "../src/tenant-databases.ts";
import { databaseUrlFor, readMigrationFiles, runMigrations } from "./migrations.ts";

const target = process.argv[2];
if (!target) {
  console.error("Usage: npm run db:migrate-all:dev  or  npm run db:migrate-all:step-09");
  process.exit(1);
}

const ownerUrl = process.env.DATABASE_URL;
if (!ownerUrl) {
  console.error(`DATABASE_URL is not set for "${target}". Check that its .env file exists and defines DATABASE_URL.`);
  process.exit(1);
}

const migrations = await readMigrationFiles(join(dirname(fileURLToPath(import.meta.url)), "..", "db", "migrations"));
const done: string[] = [];

for (const [binding, { database }] of Object.entries(TENANT_DATABASES)) {
  const client = new pg.Client({ connectionString: databaseUrlFor(ownerUrl, database) });
  client.on("error", (error) => console.error("pg client error:", error.message));
  try {
    await client.connect();
    const { rows } = await client.query<{ name: string }>("SELECT current_database() AS name");
    const actual = rows[0]?.name ?? "?";
    // Belt and braces: the server must confirm it is the database we meant.
    if (actual !== database) throw new Error(`expected database ${database}, the server says ${actual}`);
    console.log(`Target: ${target} / ${actual} (binding ${binding})`);

    const result = await runMigrations(client, migrations, { log: (line) => console.log(`  ${line}`) });
    console.log(
      result.applied.length === 0
        ? `  Nothing to apply: all ${result.skipped.length} migrations already ran.`
        : `  Applied ${result.applied.length} migration(s); ${result.skipped.length} already ran.`,
    );
    done.push(database);
  } catch (error) {
    // Messages from the runner name the file and Postgres' reason; a connection
    // error is reported by its code only (it could otherwise echo connection details).
    const code = (error as { code?: string }).code;
    const message = code ? `SQLSTATE ${code}` : error instanceof Error ? error.message : String(error);
    console.error(`Migration of ${database} failed: ${message}`);
    console.error(done.length ? `Done before the failure: ${done.join(", ")}.` : "No database was finished.");
    process.exitCode = 1;
    break;
  } finally {
    await client.end().catch(() => {});
  }
}

if (process.exitCode !== 1) console.log(`All tenant databases on ${target} are up to date: ${done.join(", ")}.`);
