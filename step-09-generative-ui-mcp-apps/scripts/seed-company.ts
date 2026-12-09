/**
 * Copies the demo company's sales data into YOUR company (a dev script).
 *
 *   npm run db:seed:dev     -- <your-org-id> <shared|enterprise>   -> step-08-dev (.env.dev)
 *   npm run db:seed:step-09 -- <your-org-id> <shared|enterprise>   -> step-09     (.env.step-09)
 *
 * Step 07, Phase G: the TIER chooses the database, from the same registry the
 * router uses (src/tenant-databases.ts): shared -> neondb, enterprise ->
 * stockroom_enterprise. It is required, and it must match the company's tenant
 * row in D1 (set it first with scripts/set-tier.ts, BEFORE seeding).
 *
 * Two checks before anything is copied:
 *   1. the server must confirm it is the expected database (current_database());
 *   2. the company must have NO rows in any OTHER tenant database on the same
 *      branch, so its data is never split across two databases.
 *
 * How to find your org id: see NOTES.md ("Seed your own company").
 * Safe to run twice. Prints only names and row counts; never the connection string.
 */
import pg from "pg";
import { TENANT_DATABASES } from "../src/tenant-databases.ts";
import { databaseUrlFor } from "./migrations.ts";
import { assertSeedTarget, companyRowCount, seedCompany, seedDatabaseFor } from "./seed.ts";

const USAGE = "Usage: npm run db:seed:step-09 -- <your-org-id> <shared|enterprise>";
const [target, orgId, tier] = process.argv.slice(2);
if (!target || !orgId || !tier) {
  console.error(USAGE);
  process.exit(1);
}

let chosen: ReturnType<typeof seedDatabaseFor>;
try {
  assertSeedTarget(orgId);
  chosen = seedDatabaseFor(tier);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  console.error(USAGE);
  process.exit(1);
}

const ownerUrl = process.env.DATABASE_URL;
if (!ownerUrl) {
  console.error(`DATABASE_URL is not set for "${target}". Check that its .env file exists and defines DATABASE_URL.`);
  process.exit(1);
}

/** Opens the owner's connection to one database and checks the server agrees it is that database. */
async function open(database: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: databaseUrlFor(ownerUrl!, database) });
  client.on("error", (error) => console.error("pg client error:", error.message));
  await client.connect();
  const { rows } = await client.query<{ name: string }>("SELECT current_database() AS name");
  const actual = rows[0]?.name ?? "?";
  if (actual !== database) {
    await client.end().catch(() => {});
    throw new Error(`expected database ${database}, the server says ${actual}`);
  }
  return client;
}

/** Reports a failure without ever echoing connection details (a connection error by its code only). */
function reason(error: unknown): string {
  const code = (error as { code?: string }).code;
  return code ? `SQLSTATE ${code}` : error instanceof Error ? error.message : String(error);
}

try {
  // Guard: no rows for this company in any OTHER tenant database.
  for (const { database } of Object.values(TENANT_DATABASES)) {
    if (database === chosen.database) continue;
    const other = await open(database);
    try {
      const n = await companyRowCount(other, orgId);
      if (n > 0) {
        console.error(
          `Refused: this company already has ${n} row(s) in ${database}. Its tier and its data would disagree. ` +
            "Check its tenant row in D1 (scripts/set-tier.ts) and the tier you typed.",
        );
        process.exit(1);
      }
    } finally {
      await other.end().catch(() => {});
    }
  }

  console.log(`Seeding ${target} / ${chosen.database} (binding ${chosen.binding}).`);
  console.log(`Remember: the company's tier in D1 must already say "${tier}" (scripts/set-tier.ts).`);
  const client = await open(chosen.database);
  try {
    const counts = await seedCompany(client, orgId);
    console.log("Rows inserted this run:");
    console.table(counts);
    if (Object.values(counts).every((n) => n === 0)) console.log("Nothing new: this company already had the sample data.");
  } finally {
    await client.end().catch(() => {});
  }
} catch (error) {
  console.error("Seed failed (nothing was saved):", reason(error));
  process.exitCode = 1;
}
