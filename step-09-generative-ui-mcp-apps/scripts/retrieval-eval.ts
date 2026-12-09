/**
 * Step 08, Phase F: the retrieval question set (evals/retrieval.json) and how
 * a run is scored (README prompt 7). Used by the CLI (scripts/eval-retrieval.ts)
 * and by the CI gate (test/retrieval-eval.test.ts).
 *
 * Everything here is pure except searchTop3(), which takes a database client
 * from its caller. The threshold is applied with applyThreshold() from
 * src/search.ts: the same function the search_sales_policy tool uses, so the
 * eval scores exactly what the tool would return.
 *
 * Scoring (phase-F-plan.txt, F-D2):
 *   an answerable question is FOUND when its expected (document, line) is
 *   among the passages returned (top 3, each >= threshold);
 *   an abstain question is CORRECT when nothing is returned.
 */
import { z } from "zod";
// ".ts" in the paths: this file runs in Node (type stripping).
import type { Embedder } from "../src/embed.ts";
import type { PolicyDocument } from "../src/policy-format.ts";
import { QUERIES } from "../src/queries.ts";
import { applyThreshold, vectorText, type PassageRow, type PolicyPassage } from "../src/search.ts";
import type { Queryable } from "./migrations.ts";

// ---------------------------------------------------------------------------
// The question set
// ---------------------------------------------------------------------------

const Expect = z.union([z.literal("abstain"), z.strictObject({ document: z.string().min(1), line: z.number().int().min(1) })]);

const QuestionSetSchema = z.strictObject({
  version: z.literal(1),
  companies: z.record(
    z.string(),
    z.strictObject({
      orgId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
      tier: z.enum(["shared", "enterprise"]),
      folder: z.string().regex(/^[a-z0-9-]+$/),
    }),
  ),
  questions: z.array(
    z.strictObject({
      id: z.string().regex(/^[A-Z][0-9]+$/),
      company: z.string(),
      question: z.string().min(3).max(500),
      expect: Expect,
    }),
  ),
});

export type QuestionSet = z.infer<typeof QuestionSetSchema>;
export type Question = QuestionSet["questions"][number];

/** Reads and checks the set: 12 questions, 6 per company, 5 answerable + 1 abstain each, ids unique. */
export function loadQuestionSet(json: unknown): QuestionSet {
  const set = QuestionSetSchema.parse(json);
  const companies = Object.keys(set.companies);
  if (companies.length !== 2) throw new Error("the question set must name exactly 2 companies");
  if (set.questions.length !== 12) throw new Error(`the question set must have 12 questions, not ${set.questions.length}`);
  if (new Set(set.questions.map((q) => q.id)).size !== set.questions.length) throw new Error("question ids must be unique");
  for (const company of companies) {
    const qs = set.questions.filter((q) => q.company === company);
    const abstain = qs.filter((q) => q.expect === "abstain").length;
    if (qs.length !== 6 || abstain !== 1) {
      throw new Error(`${company}: needs 6 questions, 5 answerable and 1 abstain (has ${qs.length}, ${abstain} abstain)`);
    }
  }
  for (const q of set.questions) {
    if (!set.companies[q.company]) throw new Error(`${q.id}: unknown company ${q.company}`);
  }
  return set;
}

/** Every expected (document, line) must exist in that company's policy files. Returns the problems. */
export function checkExpectations(set: QuestionSet, documents: Record<string, PolicyDocument[]>): string[] {
  const problems: string[] = [];
  for (const q of set.questions) {
    if (q.expect === "abstain") continue;
    const { document, line } = q.expect;
    const docs = documents[q.company] ?? [];
    const doc = docs.find((d) => d.documentId === document);
    if (!doc) problems.push(`${q.id}: no document ${document} for ${q.company}`);
    else if (!doc.rules.some((r) => r.line === line)) problems.push(`${q.id}: ${document} has no line ${line}`);
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

/** For each question id: the top-3 rows BEFORE the threshold (closest first). */
export type RunResults = Map<string, PassageRow[]>;

export interface QuestionScore {
  id: string;
  expect: Question["expect"];
  /** The raw top 3, before the threshold. */
  top: Array<{ document_id: string; line: number; similarity: number }>;
  /** What the tool would return at this threshold. */
  returned: PolicyPassage[];
  pass: boolean;
}

export interface RunScore {
  threshold: number;
  found: number;
  answerable: number;
  abstained: number;
  abstainable: number;
  questions: QuestionScore[];
}

const isExpected = (q: Question, p: { document_id: string; line: number }) =>
  q.expect !== "abstain" && p.document_id === q.expect.document && Number(p.line) === q.expect.line;

export function scoreRun(set: QuestionSet, results: RunResults, threshold: number): RunScore {
  const score: RunScore = { threshold, found: 0, answerable: 0, abstained: 0, abstainable: 0, questions: [] };
  for (const q of set.questions) {
    const rows = results.get(q.id);
    if (!rows) throw new Error(`no result for ${q.id}`);
    const returned = applyThreshold(rows, threshold);
    let pass: boolean;
    if (q.expect === "abstain") {
      score.abstainable++;
      pass = returned.length === 0;
      if (pass) score.abstained++;
    } else {
      score.answerable++;
      pass = returned.some((p) => isExpected(q, p));
      if (pass) score.found++;
    }
    score.questions.push({
      id: q.id,
      expect: q.expect,
      top: rows.map((r) => ({ document_id: r.document_id, line: Number(r.line), similarity: Number(r.similarity) })),
      returned,
      pass,
    });
  }
  return score;
}

export interface Sweep {
  rows: Array<{ threshold: number; found: number; abstained: number }>;
  /** The lowest similarity of an expected passage that is in its question's top 3 (null: none is). */
  lowestExpected: number | null;
  /** Answerable questions whose expected passage is not in the top 3 at all: no threshold finds them. */
  notInTop3: string[];
  /** The highest top-1 similarity among the abstain questions (null: they returned no rows). */
  highestOffTopic: number | null;
}

/** The two numbers at thresholds 0.30, 0.35 ... 0.80, and the gap between right answers and off-topic questions. */
export function sweep(set: QuestionSet, results: RunResults): Sweep {
  const rows: Sweep["rows"] = [];
  for (let t = 30; t <= 80; t += 5) {
    const s = scoreRun(set, results, t / 100);
    rows.push({ threshold: t / 100, found: s.found, abstained: s.abstained });
  }
  let lowestExpected: number | null = null;
  let highestOffTopic: number | null = null;
  const notInTop3: string[] = [];
  for (const q of set.questions) {
    const top = results.get(q.id) ?? [];
    if (q.expect === "abstain") {
      const first = top[0];
      if (first) highestOffTopic = Math.max(highestOffTopic ?? -Infinity, Number(first.similarity));
    } else {
      const hit = top.find((p) => isExpected(q, { document_id: p.document_id, line: Number(p.line) }));
      if (hit) lowestExpected = Math.min(lowestExpected ?? Infinity, Number(hit.similarity));
      else notInTop3.push(q.id);
    }
  }
  return { rows, lowestExpected, notInTop3, highestOffTopic };
}

// ---------------------------------------------------------------------------
// Running the questions
// ---------------------------------------------------------------------------

const cosine = (a: number[], b: number[]) => {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return dot / Math.sqrt(na * nb);
};

/**
 * The same ranking as QUERIES.searchPolicyPassages, done in memory over the
 * parsed policy files: cosine similarity, closest first, top 3. No database,
 * no network (with the test embedder). Exact ties are broken here by document
 * and line only so the printed report is stable; the SQL orders by distance
 * alone (so HNSW can be used), and Q4 allows such near ties.
 */
export async function evaluateOffline(
  set: QuestionSet,
  documents: Record<string, PolicyDocument[]>,
  embedder: Embedder,
): Promise<RunResults> {
  const results: RunResults = new Map();
  for (const company of Object.keys(set.companies)) {
    const passages = (documents[company] ?? []).flatMap((d) => d.rules.map((r) => ({ document_id: d.documentId, title: d.title, ...r })));
    const questions = set.questions.filter((q) => q.company === company);
    const vectors = await embedder.embed([...passages.map((p) => p.content), ...questions.map((q) => q.question)]);
    const passageVectors = vectors.slice(0, passages.length);
    questions.forEach((q, i) => {
      const qv = vectors[passages.length + i]!;
      const ranked = passages
        .map((p, j) => ({ document_id: p.document_id, title: p.title, line: p.line, content: p.content, similarity: cosine(qv, passageVectors[j]!) }))
        .sort((x, y) => y.similarity - x.similarity || x.document_id.localeCompare(y.document_id) || x.line - y.line);
      results.set(q.id, ranked.slice(0, 3));
    });
  }
  return results;
}

/**
 * One question against the database, as the company: the tool's own SQL,
 * in a transaction with the company set, always rolled back (read only).
 * Returns the raw top 3 (the threshold is applied by the scorer).
 */
export async function searchTop3(client: Queryable, orgId: string, vector: number[], model: string): Promise<PassageRow[]> {
  await client.query("BEGIN");
  try {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    return (await client.query<Record<string, unknown> & PassageRow>(QUERIES.searchPolicyPassages, [orgId, vectorText(vector), model])).rows;
  } finally {
    await client.query("ROLLBACK");
  }
}

/** '%word%' patterns for QUERIES.productsByNameWords, with ILIKE's special characters escaped. */
export function wordPatterns(text: string): string[] {
  return text
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w !== "")
    .map((w) => `%${w.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`);
}

// ---------------------------------------------------------------------------
// The baseline (evals/baseline.json)
// ---------------------------------------------------------------------------

export const BaselineEntry = z.strictObject({
  threshold: z.number(),
  found: z.number().int(),
  answerable: z.number().int(),
  abstained: z.number().int(),
  abstainable: z.number().int(),
  measured_at: z.string(),
});
export const BaselineSchema = z.record(z.string(), BaselineEntry.nullable());
export type Baseline = z.infer<typeof BaselineSchema>;

/** Why a run is worse than its baseline entry, or [] if it is not. */
export function compareToBaseline(score: RunScore, entry: z.infer<typeof BaselineEntry>): string[] {
  const problems: string[] = [];
  if (entry.threshold !== score.threshold) {
    problems.push(`the baseline was measured at threshold ${entry.threshold}, the run used ${score.threshold}: re-measure the baseline`);
  }
  if (score.found < entry.found) problems.push(`found dropped: ${score.found}/${score.answerable}, baseline ${entry.found}/${entry.answerable}`);
  if (score.abstained < entry.abstained) {
    problems.push(`abstained dropped: ${score.abstained}/${score.abstainable}, baseline ${entry.abstained}/${entry.abstainable}`);
  }
  return problems;
}

// ---------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------

const expectText = (e: Question["expect"]) => (e === "abstain" ? "abstain" : `${e.document}:${e.line}`);

export function formatReport(score: RunScore, s: Sweep): string {
  const lines: string[] = [];
  lines.push(`Per question at threshold ${score.threshold} (top 3 before the threshold):`);
  for (const q of score.questions) {
    const top = q.top.map((t) => `${t.document_id}:${t.line}=${t.similarity.toFixed(3)}`).join("  ");
    lines.push(`  ${q.pass ? "PASS" : "FAIL"} ${q.id.padEnd(3)} expect ${expectText(q.expect).padEnd(15)} ${top}`);
  }
  lines.push("");
  lines.push(`found ${score.found}/${score.answerable}, abstained ${score.abstained}/${score.abstainable}`);
  lines.push("");
  lines.push("Sweep (threshold: found, abstained):");
  for (const r of s.rows) lines.push(`  ${r.threshold.toFixed(2)}: ${r.found}/${score.answerable}, ${r.abstained}/${score.abstainable}`);
  lines.push("");
  const low = s.lowestExpected === null ? "none" : s.lowestExpected.toFixed(3);
  const high = s.highestOffTopic === null ? "none" : s.highestOffTopic.toFixed(3);
  lines.push(`Gap: lowest expected passage ${low}, highest off-topic top-1 ${high}`);
  if (s.lowestExpected !== null && s.highestOffTopic !== null) {
    lines.push(
      s.lowestExpected > s.highestOffTopic
        ? `  positive: any threshold above ${high} and at or below ${low} gets both right`
        : "  no gap: no single threshold gets every question right",
    );
  }
  if (s.notInTop3.length > 0) lines.push(`Not in the top 3 at any threshold: ${s.notInTop3.join(", ")}`);
  return lines.join("\n");
}
