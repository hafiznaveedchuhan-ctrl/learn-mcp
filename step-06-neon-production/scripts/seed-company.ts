/**
 * Copies the demo company's sales data into YOUR company (a dev script).
 *
 *   npm run db:seed:dev -- <your-org-id>        -> step-06-dev  (.env.dev)
 *   npm run db:seed:step-06 -- <your-org-id>    -> step-06      (.env.step-06, prompt 7)
 *
 * How to find your org id: see NOTES.md ("Seed your own company").
 * Safe to run twice. Prints only row counts; never the connection string.
 */
import pg from "pg";
import { assertSeedTarget, seedCompany } from "./seed.ts";

const target = process.argv[2];
const orgId = process.argv[3];
if (!target || !orgId) {
  console.error("Usage: npm run db:seed:dev -- <your-org-id>");
  process.exit(1);
}
try {
  assertSeedTarget(orgId);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error(`DATABASE_URL is not set for "${target}". Check that its .env file exists and defines DATABASE_URL.`);
  process.exit(1);
}

const client = new pg.Client({ connectionString: url });
client.on("error", (error) => console.error("pg client error:", error.message));

try {
  await client.connect();
  const counts = await seedCompany(client, orgId);
  console.log(`Seeded ${target}. Rows inserted this run:`);
  console.table(counts);
  if (Object.values(counts).every((n) => n === 0)) console.log("Nothing new: this company already had the sample data.");
} catch (error) {
  console.error("Seed failed (nothing was saved):", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
