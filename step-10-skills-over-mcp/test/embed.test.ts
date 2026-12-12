/**
 * Step 08, Phase C: the embedder (src/embed.ts) and the test embedder
 * (src/test-embedder.ts). Pure checks, offline: no database, no network.
 *
 *   E1 checkVectors: exactly N vectors of 1024 finite numbers, never all zeros
 *   E2 the test embedder is deterministic, 1024 long, finite, length 1
 *   E3 the test embedder ranks shared words (and synonyms) higher
 *   E4 selectEmbedder fails closed
 *   E5 workersAiEmbedder with a FAKE AI binding: batches of 20, checks replies
 *   E6 source scan: only the test config can select the test embedder
 *   E7 inside the test Worker, the test embedder is used and env.AI is never called
 */
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { checkVectors, EMBEDDING_DIMENSIONS, MAX_BATCH, selectEmbedder, workersAiEmbedder, type AiRunner } from "../src/embed";
import { hashEmbedder, testEmbed, TEST_EMBEDDER_MODEL } from "../src/test-embedder";

const vec = (n = EMBEDDING_DIMENSIONS, value = 0.5) => new Array<number>(n).fill(value);
/** Cosine similarity of two length-1 vectors is their dot product. */
const dot = (a: number[], b: number[]) => a.reduce((sum, x, i) => sum + x * b[i]!, 0);

describe("checkVectors and the test embedder", () => {
  it("E1. checkVectors refuses every wrong shape, and accepts 2 x 1024", () => {
    const withNaN = vec();
    withNaN[5] = Number.NaN;
    const withInf = vec();
    withInf[7] = Number.POSITIVE_INFINITY;
    expect(() => checkVectors([vec(), vec(1023)], 2)).toThrow("vector 1 has 1023 numbers, expected 1024");
    expect(() => checkVectors([withNaN], 1)).toThrow("vector 0, number 5 is not a finite number");
    expect(() => checkVectors([withInf], 1)).toThrow("vector 0, number 7 is not a finite number");
    expect(() => checkVectors([vec()], 2)).toThrow("expected 2 vectors (one per text), got 1");
    expect(() => checkVectors([vec(EMBEDDING_DIMENSIONS, 0)], 1)).toThrow("vector 0 is all zeros");
    expect(() => checkVectors([], 0)).toThrow("nothing to embed");
    const good = [vec(), vec(EMBEDDING_DIMENSIONS, -0.25)];
    expect(checkVectors(good, 2)).toEqual(good);
  });

  it("E2. the test embedder is deterministic, 1024 long, finite and of length 1", async () => {
    const text = "A salesperson may give a discount of up to 10 percent on an order without approval.";
    const [a, b] = await hashEmbedder().embed([text, text]);
    expect(a).toEqual(b);
    expect(testEmbed(text)).toEqual(a);
    expect(a).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(a!.every(Number.isFinite)).toBe(true);
    expect(Math.abs(1 - Math.sqrt(dot(a!, a!)))).toBeLessThan(1e-9);
    expect(hashEmbedder().model).toBe(TEST_EMBEDDER_MODEL);
    // Text with nothing left after the stop words is refused, never a zero vector.
    expect(() => testEmbed("the of a")).toThrow("nothing to embed");
  });

  it("E3. shared words and synonyms score higher (enough to test ranking and the threshold)", () => {
    const question = testEmbed("biggest discount for a new customer");
    const discountRule = testEmbed("New customers get no discount on their first order.");
    const returnsRule = testEmbed("Refunds are given as store credit, never as cash.");
    const close = dot(question, discountRule);
    const far = dot(question, returnsRule);
    console.log(`[report] E3 discount question: discounts 3 = ${close.toFixed(3)}, returns 4 = ${far.toFixed(3)}`);
    expect(close - far).toBeGreaterThanOrEqual(0.1);

    // "refund" is read as "return": it matches the returns rules, not the credit terms.
    const refund = testEmbed("can I get a refund");
    const returns = [
      "Unopened items can be returned within 7 days of delivery.",
      "Opened items cannot be returned unless they arrived damaged.",
    ].map((t) => dot(refund, testEmbed(t)));
    const credit = [
      "Payment is due 15 days after the invoice date.",
      "A regular customer's credit limit is PKR 200,000.",
    ].map((t) => dot(refund, testEmbed(t)));
    console.log(`[report] E3 refund question: best returns = ${Math.max(...returns).toFixed(3)}, best credit = ${Math.max(...credit).toFixed(3)}`);
    expect(Math.max(...returns) - Math.max(...credit)).toBeGreaterThanOrEqual(0.1);
  });
});

describe("choosing the embedder", () => {
  it("E4. selectEmbedder fails closed", () => {
    // No AI binding and no test binding: an error, never a fake embedder.
    expect(() => selectEmbedder({})).toThrow("Workers AI binding AI is missing");
    expect(() => selectEmbedder({ AI: {} })).toThrow("Workers AI binding AI is missing");
    // A test binding with an unknown value: an error, never a silent fall-back.
    expect(() => selectEmbedder({ TEST_EMBEDDER: "other", AI: { run: async () => ({}) } })).toThrow("unknown test embedder");
    // The right value, in this test build: the test embedder.
    expect(selectEmbedder({ TEST_EMBEDDER: "hash-bow-v1" }).model).toBe(TEST_EMBEDDER_MODEL);
    // A real-looking AI binding and no test binding: bge-m3.
    expect(selectEmbedder({ AI: { run: async () => ({}) } }).model).toBe("@cf/baai/bge-m3");
  });

  it("E5. workersAiEmbedder with a fake AI binding: batches of 20, and every reply is checked", async () => {
    const calls: string[][] = [];
    const fake = (reply: (texts: string[]) => unknown): AiRunner => ({
      run: async (model, input) => {
        expect(model).toBe("@cf/baai/bge-m3");
        calls.push(input.text);
        return reply(input.text);
      },
    });

    const good = workersAiEmbedder(fake((texts) => ({ shape: [texts.length, 1024], data: texts.map(() => vec()) })));
    const texts = Array.from({ length: 45 }, (_, i) => `rule number ${i + 1}`);
    const out = await good.embed(texts);
    expect(MAX_BATCH).toBe(20);
    expect(calls.map((c) => c.length)).toEqual([20, 20, 5]);
    expect(out).toHaveLength(45);

    calls.length = 0;
    await expect(workersAiEmbedder(fake((t) => ({ data: t.map(() => vec(1023)) }))).embed(["a rule"])).rejects.toThrow("1023 numbers");
    await expect(workersAiEmbedder(fake(() => ({ data: [vec()] }))).embed(["one", "two"])).rejects.toThrow("expected 2 vectors");
    expect(calls).toHaveLength(2);
    // An empty text is refused BEFORE any call.
    await expect(good.embed(["fine", "  "])).rejects.toThrow("text 1 is empty");
    await expect(good.embed([])).rejects.toThrow("nothing to embed");
    expect(calls).toHaveLength(2);
  });
});

describe("only the test configuration can select the test embedder", () => {
  // Vite reads these files as text when the test is built.
  const sources = import.meta.glob<string>("../src/*.ts", { query: "?raw", import: "default", eager: true });
  const files = Object.entries(sources).map(([path, text]) => ({ file: path.replace("../src/", ""), text }));
  // Step 10, Phase B: the Worker's config moved from wrangler.jsonc to cloudflare.config.ts,
  // and its build settings to vite.config.ts. Both are checked.
  const workerConfig = Object.values(import.meta.glob<string>("../cloudflare.config.ts", { query: "?raw", import: "default", eager: true }))[0]!;
  const viteConfig = Object.values(import.meta.glob<string>("../vite.config.ts", { query: "?raw", import: "default", eager: true }))[0]!;
  const vitestConfig = Object.values(import.meta.glob<string>("../vitest.config.ts", { query: "?raw", import: "default", eager: true }))[0]!;

  it("E6. src/, cloudflare.config.ts and vite.config.ts can't select it; vitest.config.ts is the one place that does", () => {
    expect(files.map((f) => f.file)).toEqual(expect.arrayContaining(["embed.ts", "test-embedder.ts"]));
    // Only src/embed.ts names the binding, or imports the test embedder.
    // Whole word: TEST_EMBEDDER_MODEL (the model's name) is not the binding.
    expect(files.filter((f) => /\bTEST_EMBEDDER\b/.test(f.text)).map((f) => f.file)).toEqual(["embed.ts"]);
    expect(files.filter((f) => /from\s+["']\.\/test-embedder(\.ts)?["']/.test(f.text)).map((f) => f.file)).toEqual(["embed.ts"]);
    // No src file SETS it, or the build constant.
    for (const f of files) {
      expect(f.text, f.file).not.toMatch(/TEST_EMBEDDER\s*[=:]/);
      expect(f.text, f.file).not.toMatch(/__TEST_BUILD__\s*=(?!=)/); // an assignment, not a comparison (===)
    }
    // cloudflare.config.ts and vite.config.ts: never the binding, never a define;
    // and the Worker config DOES bind the real model.
    for (const [name, text] of [["cloudflare.config.ts", workerConfig], ["vite.config.ts", viteConfig]] as const) {
      expect(text, name).not.toContain("TEST_EMBEDDER");
      expect(text, name).not.toContain("__TEST_BUILD__");
      expect(text, name).not.toMatch(/\bdefine\s*:/);
    }
    expect(workerConfig).toMatch(/\bAI:\s*bindings\.ai\(/);
    // The test config is where both are set.
    expect(vitestConfig).toMatch(/TEST_EMBEDDER:\s*"hash-bow-v1"/);
    expect(vitestConfig).toMatch(/__TEST_BUILD__:\s*"true"/);
    expect(vitestConfig).toMatch(/remoteBindings:\s*false/);
  });

  it("E7. inside the test Worker the test embedder is used, and env.AI is never called", async () => {
    const ai = (env as { AI?: { run?: unknown } }).AI;
    const hasRun = typeof ai?.run === "function";
    console.log(`[report] E7 env.AI in tests (remoteBindings: false): ${ai === undefined ? "undefined" : hasRun ? "object with run()" : typeof ai}`);
    const spy = hasRun
      ? vi.spyOn(ai as AiRunner, "run").mockImplementation(async () => {
          throw new Error("the tests must never call Workers AI");
        })
      : undefined;
    try {
      const embedder = selectEmbedder(env);
      expect(embedder.model).toBe(TEST_EMBEDDER_MODEL);
      expect(await embedder.embed(["Payment is due 15 days after the invoice date."])).toHaveLength(1);
      if (spy) expect(spy).not.toHaveBeenCalled();
    } finally {
      spy?.mockRestore();
    }
  });
});
