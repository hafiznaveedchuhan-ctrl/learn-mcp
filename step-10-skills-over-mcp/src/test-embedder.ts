/**
 * Step 08, Phase C: the TEST embedder ("test-hash-bow-v1").
 *
 * It is NOT a model. It turns words into numbers with a fixed recipe, so the
 * tests and CI can check the wiring (the company, the citations, the
 * threshold) with no network, no login and no cost. It can't show how good
 * bge-m3 is: only the real run does that (book field guide F4).
 *
 * The recipe (hashed bag of words):
 *   1. lowercase, "%" becomes "percent", split on anything that isn't a
 *      letter or a digit, drop a few stop words;
 *   2. a simple plural rule ("cartons" -> "carton") and a small synonym list,
 *      so different wording can still match ("refund" -> "return");
 *   3. hash every word, and every pair of neighbouring words, with FNV-1a to
 *      one of 1024 positions; one bit of the hash picks + or -;
 *   4. scale the vector to length 1 (L2-normalise).
 * Shared words give a higher cosine similarity. The same text always gives
 * the same vector: no randomness, no clock.
 *
 * Who may use it: only the tests (selectEmbedder() in src/embed.ts decides,
 * and needs both a test-only binding from vitest.config.ts and a constant
 * only Vitest defines) and the embed script with an explicit --test-embedder
 * flag (never for the live branch).
 */
// ".ts" in the path: scripts/ load this file in Node, which needs it.
import { EMBEDDING_DIMENSIONS, type Embedder } from "./embed.ts";

export const TEST_EMBEDDER_MODEL = "test-hash-bow-v1";

/** Words too common to tell two rules apart. */
const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "can", "do", "does", "for", "from", "get", "gets",
  "i", "if", "in", "is", "it", "may", "of", "on", "or", "our", "the", "their", "they", "to", "we",
  "what", "when", "with", "you", "your",
]);

/** A small fixed synonym list: the word on the left is read as the words on the right. */
const SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  refund: ["return"],
  returned: ["return"],
  returning: ["return"],
  po: ["purchase", "order"],
  invoice: ["bill"],
  invoiced: ["bill"],
  payment: ["pay"],
  paid: ["pay"],
  paying: ["pay"],
  off: ["discount"],
  reduction: ["discount"],
  markdown: ["discount"],
  overdue: ["late"],
  client: ["customer"],
  buyer: ["customer"],
  broken: ["damaged"],
  faulty: ["damaged"],
  cap: ["limit"],
  maximum: ["limit"],
  max: ["limit"],
};

/** "cartons" -> "carton", but "less" and "was" stay. Deliberately simple. */
function singular(word: string): string {
  return word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
}

/** The words of a text after steps 1 and 2. */
export function testEmbedderWords(text: string): string[] {
  const words: string[] = [];
  for (const raw of text.toLowerCase().replaceAll("%", " percent ").split(/[^a-z0-9]+/)) {
    if (raw === "" || STOP_WORDS.has(raw)) continue;
    const word = singular(raw);
    words.push(...(SYNONYMS[word] ?? SYNONYMS[raw] ?? [word]));
  }
  return words;
}

/** FNV-1a, 32-bit, over the string's UTF-16 code units (the same in the Worker and in Node). */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function add(vector: number[], feature: string, weight: number): void {
  const hash = fnv1a(feature);
  const sign = hash >>> 31 === 1 ? -1 : 1; // the top bit picks the direction
  const index = hash % EMBEDDING_DIMENSIONS;
  vector[index] = (vector[index] ?? 0) + sign * weight;
}

/** One text -> 1024 numbers of length 1. Throws if no word is left to embed. */
export function testEmbed(text: string): number[] {
  const words = testEmbedderWords(text);
  if (words.length === 0) throw new Error("nothing to embed: the text has no words left after removing stop words");
  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  words.forEach((word, i) => {
    add(vector, `w:${word}`, 1);
    if (i > 0) add(vector, `p:${words[i - 1]} ${word}`, 0.5); // word pairs keep a little of the order
  });
  const length = Math.sqrt(vector.reduce((sum, x) => sum + x * x, 0));
  // Opposite signs can cancel exactly only in theory; refuse rather than divide by zero.
  if (length === 0) throw new Error("nothing to embed: the words cancelled out");
  return vector.map((x) => x / length);
}

/** The test embedder as an Embedder (same interface as the real model). */
export function hashEmbedder(): Embedder {
  return {
    model: TEST_EMBEDDER_MODEL,
    async embed(texts: string[]): Promise<number[][]> {
      if (texts.length === 0) throw new Error("nothing to embed: the list is empty");
      return texts.map((text) => testEmbed(text));
    },
  };
}
