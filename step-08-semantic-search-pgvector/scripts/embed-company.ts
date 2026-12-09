/**
 * Step 08, Phase C: loads ONE company's policies (and embeds its product
 * descriptions) into its own tenant database. Used by scripts/embed.ts, and
 * by the tests with the test embedder.
 *
 * The order matters:
 *   1. EMBED FIRST, outside any transaction: every rule of every document,
 *      plus the company's product descriptions. Every vector is checked
 *      (checkVectors). If anything fails here, the database is untouched.
 *   2. Then ONE transaction, with the company set (row-level security):
 *      for each document, upsert it (version + 1 when it already exists),
 *      delete its old passages, insert the new ones; then store the product
 *      embeddings. Any error rolls ALL of it back, so the previous version
 *      stays whole.
 * The model is stored with the vectors (migration 0010), so a search never
 * compares vectors made by two different models.
 *
 * The owner role runs this (a developer script, never a tool): the company is
 * a command-line argument here, while tools take it only from the token.
 */
import { checkVectors, type Embedder } from "../src/embed.ts";
import type { Queryable } from "./migrations.ts";
import type { PolicyDocument } from "./policies.ts";
import { assertSeedTarget } from "./seed.ts";

export interface EmbedReport {
  model: string;
  documents: Array<{ documentId: string; version: number; passages: number }>;
  /** Products whose description was embedded this run. */
  products: number;
  /** Documents in the database that are not in the folder: left alone, only reported. */
  notInFolder: string[];
}

/** pgvector's text form, "[0.1,0.2,...]", sent as a parameter and cast with ::vector. */
const vectorText = (v: number[]) => `[${v.join(",")}]`;

async function setTenant(client: Queryable, orgId: string): Promise<void> {
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
}

/** The company's products that have a description, read in a transaction that is always rolled back. */
async function describedProducts(client: Queryable, orgId: string): Promise<Array<{ name: string; description: string }>> {
  await client.query("BEGIN");
  try {
    await setTenant(client, orgId);
    return (
      await client.query<{ name: string; description: string }>(
        "SELECT name, description FROM public.products WHERE org_id = $1 AND description IS NOT NULL ORDER BY name",
        [orgId],
      )
    ).rows;
  } finally {
    await client.query("ROLLBACK");
  }
}

export async function embedCompany(
  client: Queryable,
  orgId: string,
  documents: PolicyDocument[],
  embedder: Embedder,
): Promise<EmbedReport> {
  assertSeedTarget(orgId); // the same id rules as the seed: never demo-company, a safe shape
  if (documents.length === 0) throw new Error("no policy documents to load");
  const ids = documents.map((d) => d.documentId);
  if (new Set(ids).size !== ids.length) throw new Error("two documents have the same id");

  // 1. Embed everything first. Nothing is written if this fails.
  const products = await describedProducts(client, orgId);
  const texts = [...documents.flatMap((d) => d.rules.map((r) => r.content)), ...products.map((p) => p.description)];
  // Checked again here whatever the embedder, so a bad one can't reach the database.
  const vectors = checkVectors(await embedder.embed(texts), texts.length);

  // 2. One transaction for the company.
  await client.query("BEGIN");
  try {
    await setTenant(client, orgId);
    const report: EmbedReport = { model: embedder.model, documents: [], products: 0, notInFolder: [] };
    let next = 0;
    for (const doc of documents) {
      const docVectors = vectors.slice(next, next + doc.rules.length);
      next += doc.rules.length;

      const { rows } = await client.query<{ version: number }>(
        `INSERT INTO public.policy_documents (org_id, document_id, title, embedding_model)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (org_id, document_id) DO UPDATE
           SET title = EXCLUDED.title,
               embedding_model = EXCLUDED.embedding_model,
               version = public.policy_documents.version + 1
         RETURNING version`,
        [orgId, doc.documentId, doc.title, embedder.model],
      );
      // The previous version's passages go; the new ones come in. Same transaction.
      await client.query("DELETE FROM public.policy_passages WHERE org_id = $1 AND document_id = $2", [orgId, doc.documentId]);
      const inserted = await client.query<{ line: number }>(
        `INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding)
         SELECT $1, $2, d.line, d.content, d.embedding::vector
         FROM unnest($3::int[], $4::text[], $5::text[]) AS d (line, content, embedding)
         RETURNING line`,
        [orgId, doc.documentId, doc.rules.map((r) => r.line), doc.rules.map((r) => r.content), docVectors.map(vectorText)],
      );
      report.documents.push({ documentId: doc.documentId, version: rows[0]!.version, passages: inserted.rows.length });
    }

    if (products.length > 0) {
      const productVectors = vectors.slice(next);
      // Matched by name AND the exact text that was embedded: a description
      // changed in the meantime is skipped rather than given the wrong vector.
      const updated = await client.query<{ name: string }>(
        `UPDATE public.products p
            SET description_embedding = d.embedding::vector,
                description_embedding_model = $2
           FROM unnest($3::text[], $4::text[], $5::text[]) AS d (name, description, embedding)
          WHERE p.org_id = $1 AND p.name = d.name AND p.description = d.description
          RETURNING p.name`,
        [orgId, embedder.model, products.map((p) => p.name), products.map((p) => p.description), productVectors.map(vectorText)],
      );
      report.products = updated.rows.length;
    }

    const existing = await client.query<{ document_id: string }>(
      "SELECT document_id FROM public.policy_documents WHERE org_id = $1 ORDER BY document_id",
      [orgId],
    );
    report.notInFolder = existing.rows.map((r) => r.document_id).filter((id) => !ids.includes(id));

    await client.query("COMMIT");
    return report;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
