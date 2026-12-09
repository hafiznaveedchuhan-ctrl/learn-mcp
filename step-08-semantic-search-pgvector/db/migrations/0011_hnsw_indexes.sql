-- 0011: HNSW vector indexes (step 08, Phase H; README prompt 8).
--
-- vector_cosine_ops matches the <=> (cosine distance) operator that
-- QUERIES.searchPolicyPassages and QUERIES.findProductsByDescription order by.
-- Since Phase H both queries ORDER BY the distance ONLY, then LIMIT: the shape
-- an HNSW index can serve.
--
-- Whether the planner uses it is decided per query, by cost: check with
-- npm run db:explain:dev. Before this index (2026-12-09, step-08-dev, 11-15
-- rows per company) both searches used the company's org_id index plus a
-- top-N sort.
--
-- Tenancy: one HNSW index per table covers EVERY company in the database, and
-- the org_id filter is applied to what the index returns. On a large shared
-- table a small company could then get fewer rows than the LIMIT. pgvector
-- 0.8+ (Neon has 0.8.7) offers hnsw.iterative_scan for that; it is NOT turned
-- on here. Enterprise companies have their own database, so their own index.
--
-- Not CONCURRENTLY: the migration runner wraps each file in a transaction,
-- and the tables are small. Applied in every tenant database by migrate-all.
-- HNSW is approximate: re-run the retrieval eval after adding it.

CREATE INDEX policy_passages_embedding_hnsw
  ON public.policy_passages USING hnsw (embedding vector_cosine_ops);

CREATE INDEX products_description_embedding_hnsw
  ON public.products USING hnsw (description_embedding vector_cosine_ops);
