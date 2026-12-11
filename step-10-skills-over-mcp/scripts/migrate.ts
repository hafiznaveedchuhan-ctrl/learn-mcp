/**
 * Applies db/migrations/*.sql to ONE database (the one DATABASE_URL names).
 *
 * Step 07: use scripts/migrate-all.ts instead (npm run db:migrate-all:dev or
 * db:migrate-all:step-10). It migrates EVERY tenant database, so the enterprise
 * database can't fall behind. This single-database runner has no npm script
 * any more and is kept only for reference.
 *
 * Both files are git-ignored and hold the DIRECT (non-pooled) connection
 * string. Node loads them with --env-file; this script never prints the URL,
 * only the target label and the database name the server reports.
 * Runs with Node's built-in TypeScript support (Node 22.18 or newer).
 */
import pg from "pg";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readMigrationFiles, runMigrations } from "./migrations.ts";

const target = process.argv[2];
if (!target) {
  console.error("Use npm run db:migrate-all:dev or npm run db:migrate-all:step-10 instead (since step 07).");
  process.exit(1);
}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error(`DATABASE_URL is not set for "${target}". Check that its .env file exists and defines DATABASE_URL.`);
  process.exit(1);
}

// db/migrations next to this script's folder, wherever npm run is started from.
const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "db", "migrations");
const client = new pg.Client({ connectionString: url });
client.on("error", (error) => console.error("pg client error:", error.message));

try {
  await client.connect();
  const { rows } = await client.query<{ name: string }>("SELECT current_database() AS name");
  console.log(`Target: ${target} (database ${rows[0]?.name ?? "?"})`);

  const result = await runMigrations(client, await readMigrationFiles(migrationsDir), {
    log: (line) => console.log(`  ${line}`),
  });
  console.log(
    result.applied.length === 0
      ? `Nothing to apply: all ${result.skipped.length} migrations already ran.`
      : `Applied ${result.applied.length} migration(s); ${result.skipped.length} already ran.`,
  );
} catch (error) {
  console.error("Migration failed:", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
