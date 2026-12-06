/**
 * Runs ONE .sql file against step-07-dev and prints every result as a table.
 *
 *   npm run db:query:dev -- db/anomalies/1_update_anomaly.sql
 *
 * SAFE BY DESIGN: the whole file runs inside BEGIN ... ROLLBACK, so a demo
 * UPDATE, INSERT or DELETE is shown and then undone. Nothing this script runs
 * ever stays in the database. A statement that fails (like the insert anomaly)
 * is printed as an error, which is the point of that demo.
 *
 * It reads as demo-company (app.tenant_id, row-level security).
 *
 * DATABASE_URL comes from .env.dev (via node --env-file); it is never printed.
 */
import pg from "pg";
import { readFile } from "node:fs/promises";

const file = process.argv[2];
if (!file) {
  console.error("Usage: npm run db:query:dev -- <path/to/file.sql>");
  process.exit(1);
}
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set. Check that .env.dev exists and defines DATABASE_URL.");
  process.exit(1);
}

const client = new pg.Client({ connectionString: url });
client.on("error", (error) => console.error("pg client error:", error.message));

try {
  await client.connect();
  const { rows } = await client.query<{ name: string }>("SELECT current_database() AS name");
  console.log(`Database: ${rows[0]?.name ?? "?"}   File: ${file}   (runs inside BEGIN ... ROLLBACK)\n`);

  const sql = await readFile(file, "utf8");
  await client.query("BEGIN");
  try {
    // Step 06 Phase D: row-level security is forced (migration 0007), so the
    // owner too sees only the company set here. The demo files are about the
    // demo company's data. Transaction-local, like everything else in the run.
    await client.query("SELECT set_config('app.tenant_id', 'demo-company', true)");
    // No parameters, so pg runs the file as one simple query and returns one
    // result per statement.
    const raw = (await client.query(sql)) as unknown;
    const results = (Array.isArray(raw) ? raw : [raw]) as pg.QueryResult[];
    results.forEach((result, i) => {
      const label = `#${i + 1} ${result.command}`;
      if (result.command === "SELECT") {
        console.log(`${label}: ${result.rows.length} row(s)`);
        if (result.rows.length > 0) console.table(result.rows);
      } else {
        console.log(`${label}: ${result.rowCount ?? 0} row(s) affected`);
      }
    });
  } catch (error) {
    console.log(`ERROR from Postgres: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await client.query("ROLLBACK");
    console.log("\nROLLBACK done: nothing above was saved.");
  }
} catch (error) {
  console.error("Query run failed:", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
