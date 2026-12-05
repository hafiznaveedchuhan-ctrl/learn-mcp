/**
 * Applies db/migrations/*.sql to one Neon branch.
 *
 *   npm run db:migrate:dev       -> step-06-dev  (DATABASE_URL from .env.dev)
 *   npm run db:migrate:step-06   -> step-06      (DATABASE_URL from .env.step-06)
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
  console.error("Usage: npm run db:migrate:dev  or  npm run db:migrate:step-06");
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
