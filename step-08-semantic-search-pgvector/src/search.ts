/**
 * Step 08, Phase D: search by meaning (README prompt 5).
 *
 * The tools (src/server.ts) embed the user's text FIRST, outside any
 * transaction, then call one of these inside forTenant(), which sets the
 * company for row-level security. The SQL is fixed text in src/queries.ts, so
 * the query check covers it; nothing here imports the database driver.
 *
 * Below THRESHOLD a row is dropped. When nothing is left, the tools give the
 * SAME fixed answer every time: it never echoes the question and never says
 * how close the best row was, so "no policies at all", "nothing close" and
 * "another company has a matching rule" all look the same.
 */
// ".ts": the retrieval eval (scripts/, run by Node) imports this file too.
import { QUERIES } from "./queries.ts";
import type { TenantDb } from "./tenant";

/**
 * MEASURED (Phase G, 2026-12-09): bge-m3 on step-08-dev, the 12-question set
 * in evals/retrieval.json (npm run eval:retrieval:dev).
 *   found 10/10 at every threshold up to 0.65; abstained 0/2 at 0.50, 2/2 from 0.60.
 *   Gap: highest off-topic top-1 0.570 (K6), lowest right passage 0.669 (L4).
 *   0.62 is the middle of the gap: about 0.05 of margin on each side.
 * Used by BOTH tools. find_products' three product-code questions scored
 * 0.646, 0.672 and 0.712, all above it. Re-measure both baselines
 * (evals/baseline.json) whenever this changes: CI fails until you do.
 */
export const THRESHOLD = 0.62;

/** At most this many passages per search (the SQL says LIMIT 3 too). */
export const MAX_PASSAGES = 3;

export const ABSTAIN_MESSAGE =
  "The company's sales policies do not cover this question. Tell the user the policies don't cover it. " +
  "Don't guess and don't answer from general knowledge.";

export const NO_MATCH_MESSAGE =
  "No product in the company's catalog has a description close enough to this. Tell the user nothing matched; " +
  "don't suggest products that are not in the catalog.";

export interface PolicyPassage {
  document_id: string;
  title: string;
  line: number;
  content: string;
  similarity: number;
}

export interface ProductMatch {
  name: string;
  category: string;
  price: number;
  description: string;
  similarity: number;
}

/** pgvector's text form, "[0.1,0.2,...]", sent as a parameter and cast with ::vector. */
export function vectorText(vector: number[]): string {
  return `[${vector.join(",")}]`;
}

/** Similarity for people and models: 3 decimals is plenty. */
const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** One row of QUERIES.searchPolicyPassages, as the driver returns it. */
export interface PassageRow {
  document_id: string;
  title: string;
  line: number | string;
  content: string;
  similarity: number | string;
}

/**
 * The ONE place the threshold is applied to policy passages: at or above
 * `threshold`, at most three, closest first, similarity rounded. The tool and
 * the retrieval eval (scripts/retrieval-eval.ts) both use it, so the eval
 * scores exactly what the tool would return.
 */
export function applyThreshold(rows: PassageRow[], threshold: number = THRESHOLD): PolicyPassage[] {
  return rows
    .map((r) => ({ ...r, line: Number(r.line), similarity: Number(r.similarity) }))
    .filter((r) => r.similarity >= threshold)
    .slice(0, MAX_PASSAGES)
    .map((r) => ({ ...r, similarity: round3(r.similarity) }));
}

/** The (up to three) passages at or above THRESHOLD, closest first. */
export async function searchPolicies(db: TenantDb, vector: number[], model: string): Promise<PolicyPassage[]> {
  const rows = await db.query<Record<string, unknown> & PassageRow>(QUERIES.searchPolicyPassages, [db.orgId, vectorText(vector), model]);
  return applyThreshold(rows);
}

/** The company's products whose description is at or above THRESHOLD, closest first. */
export async function findProducts(db: TenantDb, vector: number[], model: string, limit: number): Promise<ProductMatch[]> {
  const rows = await db.query<{ name: string; category: string; price: number; description: string; similarity: number }>(
    QUERIES.findProductsByDescription,
    [db.orgId, vectorText(vector), model, limit],
  );
  return rows
    .map((r) => ({ ...r, price: Number(r.price), similarity: Number(r.similarity) }))
    .filter((r) => r.similarity >= THRESHOLD)
    .map((r) => ({ ...r, similarity: round3(r.similarity) }));
}
