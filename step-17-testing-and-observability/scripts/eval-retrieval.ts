/**
 * The retrieval eval (step 08, Phase F; README prompt 7).
 *
 *   npm run eval:retrieval:offline [-- --write-baseline]
 *       The test embedder, in memory: no database, no network, no secrets.
 *   npm run eval:retrieval:dev [-- --write-baseline]
 *       bge-m3 through the Workers AI REST API, on step-08-dev, as the two
 *       dev-only eval companies (evals/retrieval.json). Read only: every search
 *       runs in a transaction with the company set, then ROLLBACK.
 *
 * Prints, for each question, the top 3 (document:line=similarity) and PASS or
 * FAIL at the current THRESHOLD (src/search.ts); then found and abstained;
 * then the same two numbers at thresholds 0.30 ... 0.80 and the gap. The dev
 * run also compares search by meaning with search by words for three
 * product-code questions.
 *
 * Compares with evals/baseline.json (the entry for the model used) and exits 1
 * if found or abstained dropped. --write-baseline records this run instead.
 *
 * Secrets: DATABASE_URL (.env.dev), CLOUDFLARE_ACCOUNT_ID and
 * WORKERS_AI_API_TOKEN (.env.workers-ai). Never printed; CLOUDFLARE_API_TOKEN
 * is never read.
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import type { Embedder } from "../src/embed.ts";
import { parsePolicy, type PolicyDocument } from "../src/policy-format.ts";
import { QUERIES } from "../src/queries.ts";
import { THRESHOLD, vectorText } from "../src/search.ts";
import { hashEmbedder } from "../src/test-embedder.ts";
import { databaseUrlFor } from "./migrations.ts";
import {
  BaselineSchema,
  compareToBaseline,
  evaluateOffline,
  formatReport,
  loadQuestionSet,
  checkExpectations,
  scoreRun,
  searchTop3,
  sweep,
  wordPatterns,
  type QuestionSet,
  type RunResults,
} from "./retrieval-eval.ts";
import { seedDatabaseFor } from "./seed.ts";
import { restEmbedder } from "./workers-ai-rest.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SET_FILE = join(ROOT, "evals", "retrieval.json");
const BASELINE_FILE = join(ROOT, "evals", "baseline.json");
/**
 * Three product-code style questions: search by meaning vs search by words.
 * Phase G decision (2026-12-09, bge-m3 on step-08-dev): hybrid search NOT built.
 * Meaning found the right product for all three (Saffron 10g 0.672,
 * Chickpeas 1kg 0.712, Bottled Water 1.5L x6 0.646, all above THRESHOLD 0.62),
 * and words found the same three, so words added nothing. Revisit if a future
 * run shows words finding a product that meaning misses.
 */
const PRODUCT_CODE_QUESTIONS = ["Saffron 10g", "chickpeas 1 kg", "water 1.5L x6"];

const USAGE = "Usage: npm run eval:retrieval:offline   or   npm run eval:retrieval:dev   [-- --write-baseline]";
const args = process.argv.slice(2);
const writeBaseline = args.includes("--write-baseline");
const offline = args.includes("--offline");
const target = args.find((a) => !a.startsWith("--"));

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

if (offline === (target !== undefined)) stop(USAGE);
if (target !== undefined && target !== "step-08-dev") stop("The eval companies exist only on step-08-dev. " + USAGE);

/** A failure, without ever echoing connection details or the token. */
function reason(error: unknown): string {
  const code = (error as { code?: string }).code;
  return code ? `SQLSTATE ${code}` : error instanceof Error ? error.message : String(error);
}

async function readPolicies(folder: string): Promise<PolicyDocument[]> {
  const dir = join(ROOT, "policies", folder);
  const files = (await readdir(dir)).filter((f) => f.endsWith(".md")).sort();
  return Promise.all(files.map(async (f) => parsePolicy(f, await readFile(join(dir, f), "utf8"))));
}

async function open(ownerUrl: string, database: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: databaseUrlFor(ownerUrl, database) });
  client.on("error", (error) => console.error("pg client error:", error.message));
  await client.connect();
  const { rows } = await client.query<{ name: string }>("SELECT current_database() AS name");
  if (rows[0]?.name !== database) {
    await client.end().catch(() => {});
    throw new Error(`expected database ${database}, the server says ${rows[0]?.name ?? "?"}`);
  }
  return client;
}

/** The real run: each company in its own database, as that company, read only. */
async function evaluateOnDatabase(set: QuestionSet, embedder: Embedder, ownerUrl: string): Promise<RunResults> {
  const results: RunResults = new Map();
  for (const [company, info] of Object.entries(set.companies)) {
    const { database } = seedDatabaseFor(info.tier);
    const client = await open(ownerUrl, database);
    try {
      const questions = set.questions.filter((q) => q.company === company);
      const vectors = await embedder.embed(questions.map((q) => q.question));
      for (const [i, q] of questions.entries()) {
        const rows = await searchTop3(client, info.orgId, vectors[i]!, embedder.model);
        results.set(q.id, rows);
      }
      if (questions.every((q) => (results.get(q.id) ?? []).length === 0)) {
        console.warn(`Note: ${info.orgId} has no passages embedded with ${embedder.model} in ${database}. Run npm run embed:dev for it first.`);
      }
      if (company === "karachi") await compareProductSearch(client, info.orgId, embedder);
    } finally {
      await client.end().catch(() => {});
    }
  }
  return results;
}

/** Search by meaning (find_products' query) beside search by words, top 1 each. */
async function compareProductSearch(client: pg.Client, orgId: string, embedder: Embedder): Promise<void> {
  const vectors = await embedder.embed(PRODUCT_CODE_QUESTIONS);
  console.log(`\nProducts, ${orgId}: search by meaning vs search by words (top 1 each)`);
  for (const [i, text] of PRODUCT_CODE_QUESTIONS.entries()) {
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      const meaning = (
        await client.query<{ name: string; similarity: number }>(QUERIES.findProductsByDescription, [orgId, vectorText(vectors[i]!), embedder.model, 1])
      ).rows[0];
      const words = (await client.query<{ name: string }>(QUERIES.productsByNameWords, [orgId, wordPatterns(text), 1])).rows[0];
      const m = meaning ? `${meaning.name} (${Number(meaning.similarity).toFixed(3)})` : "nothing";
      console.log(`  "${text}": meaning -> ${m}; words -> ${words ? words.name : "nothing"}`);
    } finally {
      await client.query("ROLLBACK");
    }
  }
}

try {
  const set = loadQuestionSet(JSON.parse(await readFile(SET_FILE, "utf8")));
  const documents: Record<string, PolicyDocument[]> = {};
  for (const [company, info] of Object.entries(set.companies)) documents[company] = await readPolicies(info.folder);
  const problems = checkExpectations(set, documents);
  if (problems.length > 0) stop(`evals/retrieval.json does not match the policy files:\n  ${problems.join("\n  ")}`);

  let embedder: Embedder;
  let results: RunResults;
  if (offline) {
    embedder = hashEmbedder();
    console.log(`Retrieval eval, offline, ${embedder.model} (in memory: no database, no network).`);
    results = await evaluateOffline(set, documents, embedder);
  } else {
    const ownerUrl = process.env.DATABASE_URL;
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
    const token = process.env.WORKERS_AI_API_TOKEN;
    if (!ownerUrl) stop("DATABASE_URL is not set: check .env.dev.");
    if (!accountId || !token) stop("CLOUDFLARE_ACCOUNT_ID and WORKERS_AI_API_TOKEN must be set: create .env.workers-ai (see .env.example).");
    if (process.env.CLOUDFLARE_API_TOKEN) console.warn("Note: CLOUDFLARE_API_TOKEN is set in this shell. It is ignored here.");
    embedder = restEmbedder({ accountId, token, fetch });
    console.log(`Retrieval eval, ${target}, ${embedder.model} (read only).`);
    results = await evaluateOnDatabase(set, embedder, ownerUrl);
  }

  const score = scoreRun(set, results, THRESHOLD);
  console.log("");
  console.log(formatReport(score, sweep(set, results)));

  const baseline = BaselineSchema.parse(JSON.parse(await readFile(BASELINE_FILE, "utf8")));
  if (writeBaseline) {
    baseline[embedder.model] = {
      threshold: score.threshold,
      found: score.found,
      answerable: score.answerable,
      abstained: score.abstained,
      abstainable: score.abstainable,
      measured_at: new Date().toISOString().slice(0, 10),
    };
    await writeFile(BASELINE_FILE, `${JSON.stringify(baseline, null, 2)}\n`);
    console.log(`\nWrote the ${embedder.model} entry to evals/baseline.json.`);
  } else {
    const entry = baseline[embedder.model];
    if (!entry) {
      console.log(`\nNo baseline for ${embedder.model} yet (evals/baseline.json). Record one with --write-baseline.`);
      // CI runs the offline eval: with nothing to compare against, it must fail, never pass vacuously.
      if (offline) process.exitCode = 1;
    } else {
      const drops = compareToBaseline(score, entry);
      if (drops.length > 0) {
        console.error(`\nWorse than the baseline:\n  ${drops.join("\n  ")}`);
        process.exitCode = 1;
      } else {
        console.log(`\nNot worse than the baseline (found ${entry.found}, abstained ${entry.abstained} at ${entry.threshold}).`);
      }
    }
  }
} catch (error) {
  console.error("Eval failed:", reason(error));
  process.exitCode = 1;
}
