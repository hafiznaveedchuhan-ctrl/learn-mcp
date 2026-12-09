/**
 * Step 08, Phase C: bge-m3 through the Workers AI REST API, for the embed
 * script on YOUR machine (the Worker uses its AI binding instead).
 *
 *   POST https://api.cloudflare.com/client/v4/accounts/<account id>/ai/run/@cf/baai/bge-m3
 *   Authorization: Bearer <token>        body: {"text": ["...", "..."]}
 *   reply: { result: { shape, data }, success, errors, messages }
 * (developers.cloudflare.com/workers-ai/get-started/rest-api/)
 *
 * The token goes ONLY into the Authorization header. No error message built
 * here contains it, the URL with it, or any header. `fetch` is a parameter,
 * so the tests can check exactly what would be sent, with no network.
 */
import { z } from "zod";
// ".ts" in the paths: this file runs in Node (type stripping).
import { assertTexts, batches, checkVectors, MODEL_ID, type Embedder } from "../src/embed.ts";

/** A Cloudflare account id: 32 hex characters. Anything else never reaches the URL. */
const ACCOUNT_ID = /^[0-9a-f]{32}$/;

/** The reply envelope. data is left as unknown here: checkVectors checks it properly. */
const Envelope = z.object({
  success: z.boolean(),
  errors: z.array(z.object({ code: z.number().optional(), message: z.string().optional() }).loose()).default([]),
  result: z.object({ data: z.unknown().optional() }).loose().nullable().optional(),
});

export interface RestEmbedderOptions {
  accountId: string;
  token: string;
  fetch: typeof fetch;
}

export function restEmbedder({ accountId, token, fetch: doFetch }: RestEmbedderOptions): Embedder {
  if (!ACCOUNT_ID.test(accountId)) {
    throw new Error("CLOUDFLARE_ACCOUNT_ID must be the 32-character hex account id (dashboard -> Workers AI -> Use REST API)");
  }
  if (typeof token !== "string" || token.trim() === "") throw new Error("WORKERS_AI_API_TOKEN is empty");
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${MODEL_ID}`;

  return {
    model: MODEL_ID,
    async embed(texts: string[]): Promise<number[][]> {
      assertTexts(texts);
      const vectors: number[][] = [];
      for (const batch of batches(texts)) {
        const response = await doFetch(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ text: batch }),
        });
        if (response.status === 401 || response.status === 403) {
          throw new Error(
            `Workers AI refused the token (HTTP ${response.status}): check WORKERS_AI_API_TOKEN has Workers AI Read + Edit for this account`,
          );
        }
        let body: unknown;
        try {
          body = await response.json();
        } catch {
          throw new Error(`Workers AI answered HTTP ${response.status} with a body that is not JSON`);
        }
        const parsed = Envelope.safeParse(body);
        if (!parsed.success) throw new Error(`Workers AI answered HTTP ${response.status} with an unexpected shape`);
        if (!response.ok || !parsed.data.success) {
          const reasons = parsed.data.errors.map((e) => `${e.code ?? "?"} ${e.message ?? ""}`.trim()).join("; ");
          throw new Error(`Workers AI failed (HTTP ${response.status}): ${reasons || "no reason given"}`);
        }
        vectors.push(...checkVectors(parsed.data.result?.data, batch.length));
      }
      return vectors;
    },
  };
}
