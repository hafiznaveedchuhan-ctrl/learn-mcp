/**
 * Step 08, Phase H: does a search use a vector index? (README prompt 8)
 *
 *   npm run db:explain:dev [-- --force-index]
 *
 * On step-08-dev only, as the two dev-only eval companies (evals/retrieval.json),
 * each in its own tenant database. For each one it runs EXPLAIN (ANALYZE,
 * BUFFERS) on the tools' OWN SQL (QUERIES.searchPolicyPassages and
 * QUERIES.findProductsByDescription), inside a transaction with the company
 * set, always rolled back: read only.
 *
 * The query vector is a passage vector already stored in the database
 * (discounts, line 1), so there is no Workers AI call and no cost.
 *
 * --force-index adds SET LOCAL enable_seqscan = off and enable_sort = off in
 * the same rolled-back transaction, so "read the company's rows and sort them"
 * is ruled out and only an index that supplies ORDER BY distance is left: it
 * shows whether the planner CAN use HNSW. A demonstration only: the Worker
 * never does this.
 *
 * Also prints the pgvector version and each table's size (table, indexes,
 * total) with its live row count, for the cost estimate.
 *
 * Secret: DATABASE_URL (.env.dev), the owner. Never printed.
 */
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { QUERIES } from "../src/queries.ts";
import { databaseUrlFor } from "./migrations.ts";
import { loadQuestionSet } from "./retrieval-eval.ts";
import { seedDatabaseFor } from "./seed.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const USAGE = "Usage: npm run db:explain:dev [-- --force-index]";
const args = process.argv.slice(2);
const forceIndex = args.includes("--force-index");
const target = args.find((a) => !a.startsWith("--"));

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}
if (target !== "step-08-dev") stop("The eval companies exist only on step-08-dev. " + USAGE);

/** A failure, without ever echoing connection details. */
function reason(error: unknown): string {
  const code = (error as { code?: string }).code;
  return code ? `SQLSTATE ${code}: ${(error as Error).message}` : error instanceof Error ? error.message : String(error);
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

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(3)} MB`;

/** Catalog facts (no company rows): pgvector version, sizes, live row counts, vector indexes. */
async function catalog(client: pg.Client): Promise<void> {
  const ext = (await client.query<{ v: string }>("SELECT extversion AS v FROM pg_extension WHERE extname = 'vector'")).rows[0];
  console.log(`  pgvector ${ext?.v ?? "NOT INSTALLED"}`);
  for (const table of ["policy_passages", "products"]) {
    const s = (
      await client.query<{ total: string; heap: string; idx: string; live: string }>(
        `SELECT pg_total_relation_size(c.oid)::text AS total, pg_relation_size(c.oid)::text AS heap,
                pg_indexes_size(c.oid)::text AS idx, coalesce(st.n_live_tup, 0)::text AS live
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           LEFT JOIN pg_stat_user_tables st ON st.relid = c.oid
          WHERE n.nspname = 'public' AND c.relname = $1`,
        [table],
      )
    ).rows[0];
    if (!s) continue;
    console.log(
      `  ${table}: live rows ${s.live}, total ${s.total} bytes (${mb(Number(s.total))}), table ${s.heap}, indexes ${s.idx}`,
    );
  }
  const hnsw = (
    await client.query<{ name: string }>(
      "SELECT indexname AS name FROM pg_indexes WHERE schemaname = 'public' AND indexdef ILIKE '%USING hnsw%' ORDER BY indexname",
    )
  ).rows.map((r) => r.name);
  console.log(`  HNSW indexes: ${hnsw.length > 0 ? hnsw.join(", ") : "none"}`);
}

/** EXPLAIN (ANALYZE, BUFFERS) of one tool query, as the company, rolled back. */
async function explain(client: pg.Client, orgId: string, label: string, sql: string, params: unknown[]): Promise<void> {
  await client.query("BEGIN");
  try {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    if (forceIndex) {
      // Demonstration only: rule out "read the company's rows and sort them",
      // so only an index that supplies ORDER BY distance (HNSW) is left.
      await client.query("SET LOCAL enable_seqscan = off");
      await client.query("SET LOCAL enable_sort = off");
    }
    const plan = (await client.query<{ "QUERY PLAN": string }>(`EXPLAIN (ANALYZE, BUFFERS) ${sql}`, params)).rows.map(
      (r) => r["QUERY PLAN"],
    );
    const usesHnsw = plan.some((l) => /hnsw/i.test(l));
    const time = plan.find((l) => l.startsWith("Execution Time"))?.trim() ?? "?";
    console.log(`\n  ${label}: ${usesHnsw ? "USES the HNSW index" : "no HNSW index"}; ${time}`);
    // The plan inlines the 1,024-number query vector; print '[vector]' instead.
    for (const line of plan) console.log(`    ${line.replace(/'\[[^\]]*\]'/g, "'[vector]'")}`);
  } finally {
    await client.query("ROLLBACK");
  }
}

try {
  const ownerUrl = process.env.DATABASE_URL;
  if (!ownerUrl) stop("DATABASE_URL is not set: check .env.dev.");
  const set = loadQuestionSet(JSON.parse(await readFile(join(ROOT, "evals", "retrieval.json"), "utf8")));
  console.log(`EXPLAIN on ${target}${forceIndex ? ", with enable_seqscan = off and enable_sort = off (demonstration only)" : ""} (read only).`);

  for (const info of Object.values(set.companies)) {
    const { database } = seedDatabaseFor(info.tier);
    const client = await open(ownerUrl, database);
    try {
      console.log(`\n== ${database} (${info.tier}), company ${info.orgId}`);
      await catalog(client);

      // The query vector and model: a stored passage, read as the company, rolled back.
      await client.query("BEGIN");
      let vector: string | undefined;
      let model: string | undefined;
      try {
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [info.orgId]);
        const row = (
          await client.query<{ v: string; model: string }>(
            `SELECT p.embedding::text AS v, d.embedding_model AS model
               FROM public.policy_passages p
               JOIN public.policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id
              WHERE p.org_id = $1 AND d.org_id = $1 AND p.document_id = 'discounts' AND p.line = 1`,
            [info.orgId],
          )
        ).rows[0];
        vector = row?.v;
        model = row?.model;
      } finally {
        await client.query("ROLLBACK");
      }
      if (!vector || !model) {
        console.log(`  ${info.orgId} has no embedded discounts line 1 here: run npm run embed:dev for it first.`);
        continue;
      }
      console.log(`  query vector: the stored embedding of discounts line 1 (model ${model})`);

      await explain(client, info.orgId, "searchPolicyPassages", QUERIES.searchPolicyPassages, [info.orgId, vector, model]);
      await explain(client, info.orgId, "findProductsByDescription (limit 5)", QUERIES.findProductsByDescription, [
        info.orgId,
        vector,
        model,
        5,
      ]);
    } finally {
      await client.end().catch(() => {});
    }
  }
} catch (error) {
  console.error("Explain failed:", reason(error));
  process.exitCode = 1;
}
