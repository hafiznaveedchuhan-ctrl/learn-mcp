/**
 * Loads one company's sales policies (and embeds its product descriptions)
 * with bge-m3 on Workers AI (a dev script; step 08, Phase C).
 *
 *   npm run embed:dev     -- <your-org-id> <shared|enterprise> <policy-folder>   -> step-08-dev
 *   npm run embed:step-18 -- <your-org-id> <shared|enterprise> <policy-folder>   -> step-18
 *   (policy-folder: a folder in policies/, e.g. karachi-traders or lahore-supplies)
 *
 * Order for a company: sign up -> set-tier -> seed -> embed. The org id and
 * tier come from the command line, exactly as for the seed; the tier picks
 * the database from the registry (src/tenant-databases.ts).
 *
 * Secrets, read from the environment and NEVER printed:
 *   DATABASE_URL           the owner's string (.env.dev or .env.step-18)
 *   CLOUDFLARE_ACCOUNT_ID  and WORKERS_AI_API_TOKEN (.env.workers-ai, git-ignored)
 * CLOUDFLARE_API_TOKEN is never read: the Cloudflare CLI uses that name for deploys.
 *
 * --test-embedder uses the deterministic test embedder instead of the model
 * (no token, no network). Refused for step-18, the live branch: its vectors
 * would be useless to the real search (the model is stored with them, 0010).
 *
 * Safe to run again: each document is replaced by the new version.
 */
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import type { Embedder } from "../src/embed.ts";
import { hashEmbedder } from "../src/test-embedder.ts";
import { TENANT_DATABASES } from "../src/tenant-databases.ts";
import { embedCompany } from "./embed-company.ts";
import { databaseUrlFor } from "./migrations.ts";
import { parsePolicy, type PolicyDocument } from "./policies.ts";
import { assertSeedTarget, companyRowCount, seedDatabaseFor } from "./seed.ts";
import { restEmbedder } from "./workers-ai-rest.ts";

const USAGE = "Usage: npm run embed:dev -- <your-org-id> <shared|enterprise> <policy-folder> [--test-embedder]";
const args = process.argv.slice(2);
const useTestEmbedder = args.includes("--test-embedder");
const [target, orgId, tier, folder] = args.filter((a) => a !== "--test-embedder");

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

if (!target || !orgId || !tier || !folder) stop(USAGE);

let chosen!: ReturnType<typeof seedDatabaseFor>; // assigned below, or the script stops
try {
  assertSeedTarget(orgId);
  chosen = seedDatabaseFor(tier);
} catch (error) {
  stop(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
}

// Step 18: staging is live too (testers and the release gate use it).
if (useTestEmbedder && (target === "step-18" || target === "step-18-staging")) stop(`--test-embedder is refused for ${target} (a live branch). Use the real model.`);

const policiesRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "policies");
const folders = (await readdir(policiesRoot, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
if (!folders.includes(folder)) stop(`Unknown policy folder "${folder}". Choose one of: ${folders.join(", ")}`);

const ownerUrl = process.env.DATABASE_URL;
if (!ownerUrl) stop(`DATABASE_URL is not set for "${target}". Check that its .env file exists and defines DATABASE_URL.`);

let embedder!: Embedder; // assigned below, or the script stops
if (useTestEmbedder) {
  embedder = hashEmbedder();
} else {
  if (process.env.CLOUDFLARE_API_TOKEN) {
    console.warn("Note: CLOUDFLARE_API_TOKEN is set in this shell. It is ignored here; only WORKERS_AI_API_TOKEN is used.");
  }
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.WORKERS_AI_API_TOKEN;
  if (!accountId || !token) {
    stop("CLOUDFLARE_ACCOUNT_ID and WORKERS_AI_API_TOKEN must be set: create .env.workers-ai (see .env.example).");
  }
  try {
    embedder = restEmbedder({ accountId, token, fetch });
  } catch (error) {
    stop(error instanceof Error ? error.message : String(error));
  }
}

/** Reads and parses every .md file in the folder, in name order. */
async function readPolicies(dir: string): Promise<PolicyDocument[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith(".md")).sort();
  if (files.length === 0) throw new Error(`no .md files in policies/${folder}`);
  return Promise.all(files.map(async (f) => parsePolicy(f, await readFile(join(dir, f), "utf8"))));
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

/** A failure, without ever echoing connection details or the token. */
function reason(error: unknown): string {
  const code = (error as { code?: string }).code;
  return code ? `SQLSTATE ${code}` : error instanceof Error ? error.message : String(error);
}

try {
  const documents = await readPolicies(join(policiesRoot, folder));

  // The same guard as the seed: never split one company across two databases.
  for (const { database } of Object.values(TENANT_DATABASES)) {
    if (database === chosen!.database) continue;
    const other = await open(database);
    try {
      const n = await companyRowCount(other, orgId);
      if (n > 0) stop(`Refused: this company already has ${n} row(s) in ${database}. Check its tier (scripts/set-tier.ts).`);
    } finally {
      await other.end().catch(() => {});
    }
  }

  console.log(`Embedding policies/${folder} for ${target} / ${chosen!.database} (binding ${chosen!.binding}) with ${embedder!.model}.`);
  const client = await open(chosen!.database);
  try {
    if ((await companyRowCount(client, orgId)) === 0) {
      console.warn("Note: this company has no sales data in this database yet (seed it first if you want its products embedded).");
    }
    const report = await embedCompany(client, orgId, documents, embedder!);
    console.table(report.documents);
    console.log(`Products embedded: ${report.products}. Model: ${report.model}.`);
    if (report.notInFolder.length > 0) {
      console.log(`Left alone (in the database, not in the folder): ${report.notInFolder.join(", ")}`);
    }
  } finally {
    await client.end().catch(() => {});
  }
} catch (error) {
  console.error("Embed failed (nothing was saved):", reason(error));
  process.exitCode = 1;
}
