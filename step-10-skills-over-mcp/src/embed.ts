/**
 * Step 08, Phase C: turning text into vectors (embeddings).
 *
 * The model is bge-m3 on Workers AI ("@cf/baai/bge-m3"), called through the
 * Worker's AI binding (cloudflare.config.ts). Its vectors have 1,024 numbers (book
 * field guide F4), which is what the vector(1024) columns of migration 0009
 * hold. Every vector is CHECKED before it is used: exactly 1,024 finite
 * numbers, one per text, never all zeros. A wrong shape fails loudly here
 * instead of becoming a silently wrong search later.
 *
 * Plain TypeScript with no Node or Worker-only imports, so the Worker and the
 * Node scripts (scripts/embed.ts) share the same checks.
 */
// ".ts" in the path: scripts/embed.ts loads this file in Node, which needs it.
import { hashEmbedder } from "./test-embedder.ts";

export const EMBEDDING_DIMENSIONS = 1024;
export const MODEL_ID = "@cf/baai/bge-m3";

/**
 * How many texts go in one call. OUR choice: neither the model page nor the
 * limits page documents a per-request limit (checked 2026-12-09); the only
 * published limit is 3,000 embedding requests a minute. 20 short rules are far
 * below the model's 60,000-token context window.
 */
export const MAX_BATCH = 20;

/** Anything that turns texts into vectors: the real model, or the test embedder. */
export interface Embedder {
  /** Stored with every vector (migration 0010), so different models are never compared. */
  readonly model: string;
  /** One vector per text, in the same order. */
  embed(texts: string[]): Promise<number[][]>;
}

/**
 * Checks a model's answer: exactly `expectedCount` vectors, each exactly 1,024
 * finite numbers and not all zeros. Returns them typed, or throws an error
 * that names the vector and the problem (never the text).
 */
export function checkVectors(vectors: unknown, expectedCount: number): number[][] {
  if (!Number.isInteger(expectedCount) || expectedCount < 1) throw new Error("nothing to embed: no texts were given");
  if (!Array.isArray(vectors)) throw new Error("the model returned no list of vectors");
  if (vectors.length !== expectedCount) {
    throw new Error(`expected ${expectedCount} vectors (one per text), got ${vectors.length}`);
  }
  return vectors.map((vector: unknown, i) => {
    if (!Array.isArray(vector)) throw new Error(`vector ${i} is not a list of numbers`);
    if (vector.length !== EMBEDDING_DIMENSIONS) {
      throw new Error(`vector ${i} has ${vector.length} numbers, expected ${EMBEDDING_DIMENSIONS}`);
    }
    let allZero = true;
    vector.forEach((x: unknown, j) => {
      if (typeof x !== "number" || !Number.isFinite(x)) throw new Error(`vector ${i}, number ${j} is not a finite number`);
      if (x !== 0) allZero = false;
    });
    // Cosine distance needs a length; an all-zero vector has none.
    if (allZero) throw new Error(`vector ${i} is all zeros`);
    return vector as number[];
  });
}

/** Refuses an empty list or an empty text BEFORE any model is called. */
export function assertTexts(texts: string[]): void {
  if (texts.length === 0) throw new Error("nothing to embed: no texts were given");
  texts.forEach((text, i) => {
    if (typeof text !== "string" || text.trim() === "") throw new Error(`text ${i} is empty`);
  });
}

/** Splits texts into batches of at most MAX_BATCH, in order. */
export function batches<T>(items: T[], size = MAX_BATCH): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * The one method of the AI binding this file uses. Narrower than the full Ai
 * type, so the tests can pass a fake one with the same shape.
 */
export interface AiRunner {
  run(model: string, input: { text: string[] }): Promise<unknown>;
}

/** bge-m3 through the AI binding. */
export function workersAiEmbedder(ai: AiRunner): Embedder {
  return {
    model: MODEL_ID,
    async embed(texts: string[]): Promise<number[][]> {
      assertTexts(texts);
      const vectors: number[][] = [];
      for (const batch of batches(texts)) {
        // truncate_inputs stays at its default (false): an over-long text is
        // an error, never a passage that was silently cut short.
        const reply = await ai.run(MODEL_ID, { text: batch });
        const data = typeof reply === "object" && reply !== null && "data" in reply ? (reply as { data: unknown }).data : undefined;
        vectors.push(...checkVectors(data, batch.length));
      }
      return vectors;
    },
  };
}

/**
 * Defined ONLY by vitest.config.ts (define: { __TEST_BUILD__: "true" }).
 * The deploy build (cf build) never defines it, so in a deployed Worker `typeof` says
 * "undefined" and the test embedder can't be selected, not even by a secret
 * someone names TEST_EMBEDDER.
 */
declare const __TEST_BUILD__: boolean | undefined;

/** The only value of the TEST_EMBEDDER test binding that selects the test embedder. */
const TEST_EMBEDDER_VALUE = "hash-bow-v1";

/**
 * The ONE place the Worker picks its embedder. Fails closed:
 *   - the test embedder needs BOTH the TEST_EMBEDDER binding (set only in
 *     vitest.config.ts) AND a test build; anything else about it throws;
 *   - otherwise the AI binding must exist, or it throws. Never a fake
 *     embedder in place of a missing model.
 * TEST_EMBEDDER is read through a narrow local type on purpose: it is not
 * part of the Worker's Env, and test/embed.test.ts scans src/ to keep it so.
 */
export function selectEmbedder(env: object): Embedder {
  const testValue = (env as { TEST_EMBEDDER?: unknown }).TEST_EMBEDDER;
  if (testValue !== undefined) {
    const testBuild = typeof __TEST_BUILD__ !== "undefined" && __TEST_BUILD__ === true;
    if (!testBuild) throw new Error("TEST_EMBEDDER is set, but this is not a test build: refusing to use the test embedder");
    if (testValue !== TEST_EMBEDDER_VALUE) throw new Error("unknown test embedder in TEST_EMBEDDER");
    return hashEmbedder();
  }
  const ai = (env as { AI?: unknown }).AI;
  if (typeof ai !== "object" || ai === null || typeof (ai as { run?: unknown }).run !== "function") {
    throw new Error("Workers AI binding AI is missing: add it to cloudflare.config.ts");
  }
  return workersAiEmbedder(ai as AiRunner);
}
