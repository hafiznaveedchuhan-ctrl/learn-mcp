/**
 * Step 08, Phase C: loading a company's policies (scripts/embed-company.ts)
 * on the real test databases, as the owner, with the TEST embedder (no
 * network). The same code npm run embed runs with bge-m3.
 *
 *   L1 a fresh shared-tier company: 3 documents, 15 passages, 11 products embedded
 *   L2 a second run replaces each document: version 2, the old text gone
 *   L3 a failure while embedding changes nothing, and never opens the write transaction
 *   L4 an enterprise company's rows live only in its own database; others untouched
 */
import type { Client } from "pg";
import { describe, expect, it } from "vitest";
import { embedCompany } from "../scripts/embed-company.ts";
import type { Queryable } from "../scripts/migrations.ts";
import { parsePolicy, type PolicyDocument } from "../scripts/policies.ts";
import { seedCompany } from "../scripts/seed.ts";
import type { Embedder } from "../src/embed";
import type { TenantBinding } from "../src/tenant-databases";
import { hashEmbedder, TEST_EMBEDDER_MODEL } from "../src/test-embedder";
import { withOwnerDb, withOwnerTenant } from "./owner-db";
import { rowCounts } from "./tenancy/companies";

const raw = import.meta.glob<string>("../policies/*/*.md", { query: "?raw", import: "default", eager: true });

/** The parsed documents of one policies/ folder, in file-name order. */
function policies(folder: "karachi-traders" | "lahore-supplies"): PolicyDocument[] {
  return Object.keys(raw)
    .filter((p) => p.includes(`/policies/${folder}/`))
    .sort()
    .map((p) => parsePolicy(p.split("/").pop()!, raw[p]!));
}

/** A fresh company id shaped like a Better Auth id. */
const newOrgId = (label: string) => `${label}${crypto.randomUUID().replaceAll("-", "")}`.slice(0, 40);

/** What one company has, read as the owner acting for it. */
async function stateOf(orgId: string, binding: TenantBinding = "HYPERDRIVE") {
  return withOwnerTenant(
    orgId,
    async (c) => {
      const docs = (
        await c.query<{ document_id: string; version: number; embedding_model: string }>(
          "SELECT document_id, version, embedding_model FROM public.policy_documents WHERE org_id = $1 ORDER BY document_id",
          [orgId],
        )
      ).rows;
      const passages = (
        await c.query<{ n: number; dims_ok: number; contents: string[] }>(
          `SELECT count(*)::int AS n,
                  count(*) FILTER (WHERE vector_dims(embedding) = 1024)::int AS dims_ok,
                  coalesce(array_agg(content ORDER BY document_id, line), '{}') AS contents
             FROM public.policy_passages WHERE org_id = $1`,
          [orgId],
        )
      ).rows[0]!;
      const products = (
        await c.query<{ embedded: number; model: string | null }>(
          `SELECT count(description_embedding)::int AS embedded, max(description_embedding_model) AS model
             FROM public.products WHERE org_id = $1`,
          [orgId],
        )
      ).rows[0]!;
      return { docs, passages, products };
    },
    binding,
  );
}

/** A Queryable that records every statement it is sent (to prove what was, or wasn't, written). */
function recording(c: Client): { client: Queryable; statements: string[] } {
  const statements: string[] = [];
  return {
    statements,
    client: {
      query: (text, params) => {
        statements.push(text.trim().split(/\s+/)[0]!.toUpperCase());
        return c.query(text, params) as never;
      },
    },
  };
}

describe("embedCompany (scripts/embed-company.ts) with the test embedder", () => {
  it("L1. a fresh shared-tier company: 3 documents at version 1, 15 passages, 11 products embedded", async () => {
    const org = newOrgId("embedone");
    const report = await withOwnerDb(async (c) => {
      await seedCompany(c, org);
      return embedCompany(c, org, policies("karachi-traders"), hashEmbedder());
    });
    expect(report).toEqual({
      model: TEST_EMBEDDER_MODEL,
      documents: [
        { documentId: "credit-terms", version: 1, passages: 5 },
        { documentId: "discounts", version: 1, passages: 5 },
        { documentId: "returns", version: 1, passages: 5 },
      ],
      products: 11,
      notInFolder: [],
    });
    const s = await stateOf(org);
    expect(s.docs.map((d) => [d.document_id, d.version, d.embedding_model])).toEqual([
      ["credit-terms", 1, TEST_EMBEDDER_MODEL],
      ["discounts", 1, TEST_EMBEDDER_MODEL],
      ["returns", 1, TEST_EMBEDDER_MODEL],
    ]);
    expect({ n: s.passages.n, dims_ok: s.passages.dims_ok }).toEqual({ n: 15, dims_ok: 15 });
    expect(s.products).toEqual({ embedded: 11, model: TEST_EMBEDDER_MODEL });
  }, 120_000);

  it("L2. a second run replaces each document: version 2, still 15 passages, the old text gone", async () => {
    const org = newOrgId("embedtwo");
    const docs = policies("karachi-traders");
    await withOwnerDb(async (c) => {
      await seedCompany(c, org);
      await embedCompany(c, org, docs, hashEmbedder());
    });
    const oldText = docs.find((d) => d.documentId === "discounts")!.rules[1]!.content;
    const newText = "No order may get more than 8 percent off in total, even with a manager's approval.";
    const changed = docs.map((d) =>
      d.documentId === "discounts" ? { ...d, rules: d.rules.map((r) => (r.line === 2 ? { ...r, content: newText } : r)) } : d,
    );

    const report = await withOwnerDb((c) => embedCompany(c, org, changed, hashEmbedder()));
    expect(report.documents.map((d) => d.version)).toEqual([2, 2, 2]);
    const s = await stateOf(org);
    expect(s.passages.n).toBe(15);
    expect(s.passages.contents).not.toContain(oldText);
    expect(s.passages.contents).toContain(newText);
  }, 120_000);

  it("L3. a failure while embedding changes nothing, and the write transaction is never opened", async () => {
    const org = newOrgId("embedfail");
    const docs = policies("karachi-traders");
    await withOwnerDb(async (c) => {
      await seedCompany(c, org);
      await embedCompany(c, org, docs, hashEmbedder());
    });
    const before = await stateOf(org);

    // Planted failure 1: the embedder fails part-way (for example, its 2nd batch).
    let calls = 0;
    const throwing: Embedder = {
      model: TEST_EMBEDDER_MODEL,
      embed: async () => {
        calls++;
        throw new Error("planted: Workers AI failed on batch 2");
      },
    };
    // Planted failure 2: the embedder returns 1023 numbers per vector.
    const shortVectors: Embedder = {
      model: TEST_EMBEDDER_MODEL,
      embed: async (texts) => texts.map(() => new Array<number>(1023).fill(0.5)),
    };

    for (const [embedder, error] of [
      [throwing, "planted: Workers AI failed on batch 2"],
      [shortVectors, "1023 numbers"],
    ] as const) {
      const statements = await withOwnerDb(async (c) => {
        const r = recording(c);
        await expect(embedCompany(r.client, org, docs, embedder)).rejects.toThrow(error);
        return r.statements;
      });
      // Only the read (BEGIN, set_config, SELECT, ROLLBACK): no write was ever sent.
      expect(statements.filter((s) => ["INSERT", "UPDATE", "DELETE", "COMMIT"].includes(s)), String(error)).toEqual([]);
    }
    expect(calls).toBe(1);
    expect(await stateOf(org)).toEqual(before);
  }, 120_000);

  it("L4. an enterprise company's rows live only in its own database, and another company is untouched", async () => {
    const karachi = newOrgId("embedkhi");
    const lahore = newOrgId("embedlhe");
    await withOwnerDb(async (c) => {
      await seedCompany(c, karachi);
      await embedCompany(c, karachi, policies("karachi-traders"), hashEmbedder());
    }, "HYPERDRIVE");
    const karachiBefore = await stateOf(karachi, "HYPERDRIVE");

    const report = await withOwnerDb(async (c) => {
      await seedCompany(c, lahore);
      return embedCompany(c, lahore, policies("lahore-supplies"), hashEmbedder());
    }, "HYPERDRIVE_ENTERPRISE");
    expect(report.documents.map((d) => d.passages)).toEqual([5, 5, 4]); // credit-terms, discounts, returns
    expect((await stateOf(lahore, "HYPERDRIVE_ENTERPRISE")).passages.n).toBe(14);

    // Not one of Lahore's rows in ANY org_id table of the shared database.
    const shared = await rowCounts(lahore, "HYPERDRIVE");
    expect(shared["public.policy_passages"]).toBe(0);
    expect(Object.entries(shared).filter(([, n]) => n !== 0)).toEqual([]);
    // Karachi, in the other database, is exactly as it was.
    expect(await stateOf(karachi, "HYPERDRIVE")).toEqual(karachiBefore);
  }, 120_000);
});
