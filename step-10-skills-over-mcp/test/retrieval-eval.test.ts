/**
 * Step 08, Phase F: the retrieval question set and its CI gate (README prompt 7).
 *
 *   Q1 the set is well formed, and every expected (document, line) exists
 *   Q2 scoreRun on planted results: misses, wrong answers, and the counts
 *   Q3 THE CI GATE: on both test databases, with the tool's own SQL and
 *      threshold filter, found and abstained are at or above the
 *      test-hash-bow-v1 baseline, measured at the current THRESHOLD
 *   Q4 the offline numbers are the real ones: per question, the offline top-1
 *      is the database top-1 (or the two are a near tie, under 0.01 apart)
 *
 * The test embedder only matches shared words, so these numbers are a
 * regression gate, not a quality measure: the real numbers come from bge-m3
 * (npm run eval:retrieval:dev, Phase G).
 */
import { describe, expect, it } from "vitest";
import { embedCompany } from "../scripts/embed-company.ts";
import { parsePolicy, type PolicyDocument } from "../scripts/policies.ts";
import {
  BaselineSchema,
  checkExpectations,
  compareToBaseline,
  evaluateOffline,
  loadQuestionSet,
  scoreRun,
  searchTop3,
  type QuestionSet,
  type RunResults,
} from "../scripts/retrieval-eval.ts";
import type { PassageRow } from "../src/search";
import { THRESHOLD } from "../src/search";
import type { TenantBinding } from "../src/tenant-databases";
import { hashEmbedder, TEST_EMBEDDER_MODEL } from "../src/test-embedder";
import { withOwnerDb } from "./owner-db";

const rawPolicies = import.meta.glob<string>("../policies/*/*.md", { query: "?raw", import: "default", eager: true });
const rawEvals = import.meta.glob<string>("../evals/*.json", { query: "?raw", import: "default", eager: true });

const set: QuestionSet = loadQuestionSet(JSON.parse(rawEvals["../evals/retrieval.json"]!));
const baseline = BaselineSchema.parse(JSON.parse(rawEvals["../evals/baseline.json"]!));

/** The parsed policy files per question-set company ("karachi", "lahore"), in file-name order. */
function documentsByCompany(): Record<string, PolicyDocument[]> {
  const out: Record<string, PolicyDocument[]> = {};
  for (const [company, info] of Object.entries(set.companies)) {
    out[company] = Object.keys(rawPolicies)
      .filter((p) => p.includes(`/policies/${info.folder}/`))
      .sort()
      .map((p) => parsePolicy(p.split("/").pop()!, rawPolicies[p]!));
  }
  return out;
}

/** A fresh company id shaped like a Better Auth id. */
const newOrgId = (label: string) => `${label}${crypto.randomUUID().replaceAll("-", "")}`.slice(0, 40);

const bindingFor = (tier: "shared" | "enterprise"): TenantBinding => (tier === "enterprise" ? "HYPERDRIVE_ENTERPRISE" : "HYPERDRIVE");

/**
 * Every question run on the test databases: one fresh company per question-set
 * company, in its tier's database, loaded with embedCompany and the test
 * embedder; each search as that company (searchTop3: the tool's SQL, company
 * set, rolled back). Run once and shared by Q3 and Q4.
 * No seedCompany: the questions search policy passages only, so orders,
 * customers and products would only add load to the full run (it timed out
 * three other files when this test seeded two companies).
 */
let databaseRun: Promise<RunResults> | undefined;
function runOnDatabase(): Promise<RunResults> {
  databaseRun ??= (async () => {
    const documents = documentsByCompany();
    const embedder = hashEmbedder();
    const results: RunResults = new Map();
    for (const [company, info] of Object.entries(set.companies)) {
      const orgId = newOrgId(`reval${company.slice(0, 3)}`);
      const questions = set.questions.filter((q) => q.company === company);
      const vectors = await embedder.embed(questions.map((q) => q.question));
      await withOwnerDb(async (c) => {
        await embedCompany(c, orgId, documents[company]!, embedder);
        for (const [i, q] of questions.entries()) {
          results.set(q.id, await searchTop3(c, orgId, vectors[i]!, embedder.model));
        }
      }, bindingFor(info.tier));
    }
    return results;
  })();
  return databaseRun;
}

const row = (document_id: string, line: number, similarity: number): PassageRow => ({
  document_id,
  title: document_id,
  line,
  content: `${document_id} ${line}`,
  similarity,
});

describe("the retrieval eval (evals/retrieval.json)", () => {
  it("Q1. the set is well formed: 12 questions, 6 per company (5 + 1 abstain), every expected line exists", () => {
    expect(set.questions).toHaveLength(12);
    for (const company of Object.keys(set.companies)) {
      const qs = set.questions.filter((q) => q.company === company);
      expect(qs.length, company).toBe(6);
      expect(qs.filter((q) => q.expect === "abstain").length, company).toBe(1);
    }
    expect(checkExpectations(set, documentsByCompany())).toEqual([]);
    // And a broken expectation is caught, naming the question.
    const broken: QuestionSet = {
      ...set,
      questions: set.questions.map((q) => (q.id === "K1" ? { ...q, expect: { document: "credit-terms", line: 99 } } : q)),
    };
    expect(checkExpectations(broken, documentsByCompany())).toEqual(["K1: credit-terms has no line 99"]);
  });

  it("Q2. scoreRun: an expected passage below the threshold is a miss; a passage on an abstain question is wrong", () => {
    const results: RunResults = new Map();
    for (const q of set.questions) {
      if (q.expect === "abstain") results.set(q.id, []);
      else results.set(q.id, [row(q.expect.document, q.expect.line, 0.9)]);
    }
    const all = scoreRun(set, results, 0.5);
    expect([all.found, all.answerable, all.abstained, all.abstainable]).toEqual([10, 10, 2, 2]);

    // Planted: K1's right passage just below the threshold; L3 only a wrong passage; K6 answered.
    results.set("K1", [row("credit-terms", 1, 0.499)]);
    results.set("L3", [row("discounts", 2, 0.95)]);
    results.set("K6", [row("returns", 1, 0.51)]);
    const s = scoreRun(set, results, 0.5);
    expect([s.found, s.answerable, s.abstained, s.abstainable]).toEqual([8, 10, 1, 2]);
    expect(s.questions.filter((q) => !q.pass).map((q) => q.id)).toEqual(["K1", "K6", "L3"]);
    // Exactly at the threshold counts (>=), as in the tool.
    results.set("K1", [row("credit-terms", 1, 0.5)]);
    expect(scoreRun(set, results, 0.5).found).toBe(9);
  });

  it("Q3. THE CI GATE: on both test databases, found and abstained are at or above the test-embedder baseline", async () => {
    const entry = baseline[TEST_EMBEDDER_MODEL];
    expect(entry, `evals/baseline.json has no ${TEST_EMBEDDER_MODEL} entry: run npm run eval:retrieval:offline -- --write-baseline`).toBeTruthy();
    const score = scoreRun(set, await runOnDatabase(), THRESHOLD);
    const measured = `measured on the databases: found ${score.found}/${score.answerable}, abstained ${score.abstained}/${score.abstainable} at ${THRESHOLD}`;
    console.log(`[report] retrieval gate, ${measured}; baseline found ${entry!.found}, abstained ${entry!.abstained} at ${entry!.threshold}`);
    // compareToBaseline also fails if the baseline was measured at another THRESHOLD (F-D4).
    expect(compareToBaseline(score, entry!), measured).toEqual([]);
  }, 180_000);

  it("Q4. the offline run matches the database: the same top-1 per question, or a near tie (under 0.01)", async () => {
    const offline = await evaluateOffline(set, documentsByCompany(), hashEmbedder());
    const database = await runOnDatabase();
    const key = (r: PassageRow) => `${r.document_id}:${Number(r.line)}`;
    const simOf = (rows: PassageRow[], k: string) => {
      const hit = rows.find((r) => key(r) === k);
      return hit === undefined ? undefined : Number(hit.similarity);
    };
    for (const q of set.questions) {
      const off = offline.get(q.id) ?? [];
      const db = database.get(q.id) ?? [];
      expect(off.length, `${q.id} offline`).toBeGreaterThan(0);
      expect(db.length, `${q.id} database`).toBeGreaterThan(0);
      const offTop = key(off[0]!);
      const dbTop = key(db[0]!);
      if (offTop === dbTop) continue;

      // Different top-1: allowed only if, in BOTH runs, the two candidates score under 0.01 apart.
      const offGap = Math.abs(Number(off[0]!.similarity) - (simOf(off, dbTop) ?? -Infinity));
      const dbGap = Math.abs(Number(db[0]!.similarity) - (simOf(db, offTop) ?? -Infinity));
      const detail = `${q.id}: offline top-1 ${offTop}, database top-1 ${dbTop}, gaps offline ${offGap.toFixed(4)}, database ${dbGap.toFixed(4)}`;
      expect(offGap, detail).toBeLessThan(0.01);
      expect(dbGap, detail).toBeLessThan(0.01);
      console.log(`[report] near-tie tolerance used, ${detail}`);
    }
  }, 180_000);
});
