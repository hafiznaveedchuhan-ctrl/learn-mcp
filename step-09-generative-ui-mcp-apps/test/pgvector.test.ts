/**
 * Step 08, Phase B: migration 0009 (pgvector, policy documents and passages,
 * product descriptions), checked on BOTH test databases: stockroom_test
 * (shared tier) and stockroom_test_enterprise (the enterprise tier).
 *
 *   V1 the vector extension is installed in each database ([report] version)
 *   V2 both new tables have row-level security ENABLED and FORCED, with the
 *      very same policy text as products (0007)
 *   V3 vector(1024) refuses a 1023-number vector and a NaN
 *   V4 demo-company: 11 products, 11 with a description, 0 embedded yet
 *   V5 as the CONNECTOR with NO company set and NO WHERE: 0 rows in the new
 *      tables and in products (with a control: demo-company set sees 11)
 *   H-T1 (Phase H, 0011) both HNSW indexes exist in each database, on the
 *      right column, with vector_cosine_ops (the <=> operator the searches use)
 */
import type { Client } from "pg";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db";
import type { TenantBinding } from "../src/tenant-databases";
import { setTenant, withOwnerDb, withOwnerTenant } from "./owner-db";

const BINDINGS: TenantBinding[] = ["HYPERDRIVE", "HYPERDRIVE_ENTERPRISE"];
const NEW_TABLES = ["public.policy_documents", "public.policy_passages"] as const;

/** A pgvector text literal of `n` numbers, e.g. "[0.5,0.5,...]". */
const vectorLiteral = (n: number, value = "0.5") => `[${new Array<string>(n).fill(value).join(",")}]`;

/** One attempt inside a savepoint, so a refused statement doesn't end the transaction. */
async function attempt(c: Client, sql: string, params: unknown[]): Promise<{ ok: boolean; code?: string; message?: string }> {
  await c.query("SAVEPOINT attempt");
  try {
    await c.query(sql, params);
    await c.query("RELEASE SAVEPOINT attempt");
    return { ok: true };
  } catch (error) {
    await c.query("ROLLBACK TO SAVEPOINT attempt");
    const e = error as { code?: string; message?: string };
    return { ok: false, code: e.code, message: e.message };
  }
}

describe("migration 0009 on both tenant databases", () => {
  it("V1. the vector extension is installed in each database", async () => {
    for (const binding of BINDINGS) {
      const rows = await withOwnerDb(
        async (c) =>
          (
            await c.query<{ extversion: string; schema: string }>(
              `SELECT e.extversion, n.nspname AS schema
                 FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
                WHERE e.extname = 'vector'`,
            )
          ).rows,
        binding,
      );
      expect(rows, binding).toHaveLength(1);
      expect(rows[0]!.schema, binding).toBe("public");
      console.log(`[report] ${binding}: pgvector ${rows[0]!.extversion}`);
    }
  });

  it("V2. both new tables: row-level security ENABLED and FORCED, with the same policy text as products", async () => {
    for (const binding of BINDINGS) {
      const { flags, policies } = await withOwnerDb(async (c) => {
        const flags = (
          await c.query<{ table: string; rls: boolean; forced: boolean }>(
            `SELECT n.nspname || '.' || t.relname AS table, t.relrowsecurity AS rls, t.relforcerowsecurity AS forced
               FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace
              WHERE n.nspname || '.' || t.relname = ANY ($1)
              ORDER BY 1`,
            [[...NEW_TABLES]],
          )
        ).rows;
        const policies = (
          await c.query<{ table: string; policyname: string; cmd: string; roles: string; qual: string; with_check: string }>(
            `SELECT schemaname || '.' || tablename AS table, policyname, cmd, roles::text AS roles, qual, with_check
               FROM pg_policies
              WHERE schemaname || '.' || tablename = ANY ($1)
              ORDER BY 1`,
            [[...NEW_TABLES, "public.products"]],
          )
        ).rows;
        return { flags, policies };
      }, binding);

      expect(flags, binding).toEqual(NEW_TABLES.map((table) => ({ table, rls: true, forced: true })));
      const products = policies.find((p) => p.table === "public.products")!;
      expect(products, binding).toBeDefined();
      for (const table of NEW_TABLES) {
        const p = policies.find((x) => x.table === table);
        expect(p, `${binding} ${table}`).toBeDefined();
        expect({ name: p!.policyname, cmd: p!.cmd, roles: p!.roles, qual: p!.qual, with_check: p!.with_check }, `${binding} ${table}`).toEqual({
          name: products.policyname,
          cmd: products.cmd,
          roles: products.roles,
          qual: products.qual,
          with_check: products.with_check,
        });
      }
    }
  });

  it("V3. vector(1024) refuses a 1023-number vector (22000) and a NaN", async () => {
    for (const binding of BINDINGS) {
      const outcome = await withOwnerDb(async (c) => {
        await c.query("BEGIN");
        try {
          const org = `vectorshape${binding.toLowerCase()}`;
          await setTenant(c, org);
          // Phase C (0010): a document records the model of its vectors.
          await c.query(
            "INSERT INTO public.policy_documents (org_id, document_id, title, embedding_model) VALUES ($1, 'shape-check', 'Shape check', 'test-hash-bow-v1')",
            [org],
          );
          const insert = (vector: string) =>
            attempt(
              c,
              "INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, 'shape-check', 1, 'x', $2::vector)",
              [org, vector],
            );
          const short = await insert(vectorLiteral(1023));
          const nan = await insert(`[NaN,${new Array<string>(1023).fill("0.5").join(",")}]`);
          const right = await insert(vectorLiteral(1024)); // control: the right shape goes in
          return { short, nan, right };
        } finally {
          await c.query("ROLLBACK"); // nothing is kept
        }
      }, binding);

      expect(outcome.short.code, `${binding}: ${outcome.short.message}`).toBe("22000");
      expect(outcome.short.message, binding).toMatch(/1024/);
      expect(outcome.nan.ok, binding).toBe(false);
      expect(outcome.nan.message, binding).toMatch(/NaN/i);
      expect(outcome.right, binding).toEqual({ ok: true });
    }
  });

  it("V4. demo-company: 11 products, 11 with a description, none embedded yet", async () => {
    for (const binding of BINDINGS) {
      const counts = await withOwnerTenant(
        "demo-company",
        async (c) =>
          (
            await c.query<{ products: number; described: number; embedded: number }>(
              `SELECT count(*)::int AS products,
                      count(*) FILTER (WHERE description IS NOT NULL)::int AS described,
                      count(description_embedding)::int AS embedded
                 FROM public.products WHERE org_id = 'demo-company'`,
            )
          ).rows[0]!,
        binding,
      );
      expect(counts, binding).toEqual({ products: 11, described: 11, embedded: 0 });
    }
  });

  it("V6. (0010) every vector records its model: a document needs one, and a product embedding never comes without it", async () => {
    for (const binding of BINDINGS) {
      const outcome = await withOwnerDb(async (c) => {
        await c.query("BEGIN");
        try {
          const org = `vectormodel${binding.toLowerCase()}`;
          await setTenant(c, org);
          const noModel = await attempt(c, "INSERT INTO public.policy_documents (org_id, document_id, title) VALUES ($1, 'no-model', 'No model')", [org]);
          const withModel = await attempt(
            c,
            "INSERT INTO public.policy_documents (org_id, document_id, title, embedding_model) VALUES ($1, 'with-model', 'With model', 'test-hash-bow-v1')",
            [org],
          );
          await setTenant(c, "demo-company");
          const update = (sql: string) => attempt(c, sql, [vectorLiteral(1024)]);
          const vectorOnly = await update(
            "UPDATE public.products SET description_embedding = $1::vector WHERE org_id = 'demo-company' AND name = 'Chickpeas 1kg'",
          );
          const both = await update(
            "UPDATE public.products SET description_embedding = $1::vector, description_embedding_model = 'test-hash-bow-v1' WHERE org_id = 'demo-company' AND name = 'Chickpeas 1kg'",
          );
          return { noModel, withModel, vectorOnly, both };
        } finally {
          await c.query("ROLLBACK"); // nothing is kept: demo-company stays unembedded (V4)
        }
      }, binding);

      expect(outcome.noModel.code, `${binding}: ${outcome.noModel.message}`).toBe("23502"); // NOT NULL
      expect(outcome.withModel, binding).toEqual({ ok: true }); // control
      expect(outcome.vectorOnly.code, `${binding}: ${outcome.vectorOnly.message}`).toBe("23514"); // CHECK
      expect(outcome.both, binding).toEqual({ ok: true }); // control
    }
  });

  it("V5. as the connector with NO company set and NO WHERE, the new tables and products show 0 rows", async () => {
    for (const binding of BINDINGS) {
      const seen = await withDb(async (c) => {
        await c.query("BEGIN");
        try {
          const counts: Record<string, number> = {};
          // Fixed names from this file only. No WHERE on purpose: row-level security alone decides.
          for (const table of [...NEW_TABLES, "public.products"]) {
            counts[table] = (await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]!.n;
          }
          // CONTROL: the same connection, with demo-company set, does see its 11 products.
          await c.query("SELECT set_config('app.tenant_id', 'demo-company', true)");
          const control = (await c.query<{ n: number }>("SELECT count(*)::int AS n FROM public.products")).rows[0]!.n;
          return { counts, control };
        } finally {
          await c.query("ROLLBACK").catch(() => {});
        }
      }, binding);
      expect(seen.counts, binding).toEqual({ "public.policy_documents": 0, "public.policy_passages": 0, "public.products": 0 });
      expect(seen.control, binding).toBe(11);
    }
  });

  it("H-T1. (0011) both HNSW indexes exist in each database, with vector_cosine_ops", async () => {
    for (const binding of BINDINGS) {
      const rows = await withOwnerDb(
        async (c) =>
          (
            await c.query<{ index: string; table: string; method: string; column: string; opclass: string }>(
              `SELECT i.relname AS index, t.relname AS table, am.amname AS method,
                      a.attname AS column, oc.opcname AS opclass
                 FROM pg_index x
                 JOIN pg_class i ON i.oid = x.indexrelid
                 JOIN pg_class t ON t.oid = x.indrelid
                 JOIN pg_namespace n ON n.oid = t.relnamespace
                 JOIN pg_am am ON am.oid = i.relam
                 JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = x.indkey[0]
                 JOIN pg_opclass oc ON oc.oid = x.indclass[0]
                WHERE n.nspname = 'public' AND am.amname = 'hnsw'
                ORDER BY i.relname`,
            )
          ).rows,
        binding,
      );
      expect(rows, binding).toEqual([
        { index: "policy_passages_embedding_hnsw", table: "policy_passages", method: "hnsw", column: "embedding", opclass: "vector_cosine_ops" },
        {
          index: "products_description_embedding_hnsw",
          table: "products",
          method: "hnsw",
          column: "description_embedding",
          opclass: "vector_cosine_ops",
        },
      ]);
    }
  });
});
