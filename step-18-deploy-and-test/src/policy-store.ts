/**
 * Step 08, Phase E: replaces one policy document for the caller's company,
 * inside the caller's forTenant() transaction (so the company is set for
 * row-level security, and any error rolls all of it back).
 *
 * The vectors are made BEFORE this runs (outside the transaction) and are one
 * per rule, in rule order. The model is stored on the document (0010), so a
 * search never compares them with another model's question.
 */
import type { PolicyDocument } from "./policy-format";
import { QUERIES } from "./queries";
import { vectorText } from "./search";
import type { TenantDb } from "./tenant";

/** Step 16: the current title of a company document, or undefined when it doesn't exist yet. */
export async function policyDocumentTitle(db: TenantDb, documentId: string): Promise<string | undefined> {
  const [row] = await db.query<{ title: string }>(QUERIES.policyDocumentTitle, [db.orgId, documentId]);
  return row?.title;
}

export async function replacePolicyDocument(
  db: TenantDb,
  doc: PolicyDocument,
  vectors: number[][],
  model: string,
): Promise<{ version: number; passages: number }> {
  if (vectors.length !== doc.rules.length) {
    // A programming error, never user input: checkVectors already matched the counts.
    throw new Error(`expected ${doc.rules.length} vectors, got ${vectors.length}`);
  }
  const [row] = await db.query<{ version: number }>(QUERIES.upsertPolicyDocument, [db.orgId, doc.documentId, doc.title, model]);
  await db.query(QUERIES.deletePolicyPassages, [db.orgId, doc.documentId]);
  const inserted = await db.query<{ line: number }>(QUERIES.insertPolicyPassages, [
    db.orgId,
    doc.documentId,
    doc.rules.map((r) => r.line),
    doc.rules.map((r) => r.content),
    vectors.map(vectorText),
  ]);
  return { version: Number(row?.version), passages: inserted.length };
}
