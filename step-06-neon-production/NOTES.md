Live /mcp URL: (to add after the deploy in prompt 7)

# Step 06 notes

## Which check catches which bug

DRAFT by Claude from the test run of 2026-12-06 (`npm test`: 13 files, 132/132 passed, 424 s). Rewrite in my own words.

The three bugs are planted inside permanent tests (`test/data-matrix.test.ts`, `test/query-check.test.ts`). No source file and no applied migration is ever edited to plant them.

| Planted bug | Data matrix (`test/data-matrix.test.ts`) | Query check (`test/query-check.test.ts`) | What the run showed |
|---|---|---|---|
| 1. A policy with `WITH CHECK (true)` on `public.orders` (planted inside a transaction on the test database, then rolled back) | **Catches it.** The INSERT cell "write a row for company B while acting as A" is no longer refused. | Doesn't apply: the query text is unchanged. | Acting as the connector with company A set, an order for B's real customer was inserted (1 row). The matrix reported `public.orders: INSERT for B was not refused`. After the ROLLBACK, the same check passed again. |
| 2. A tool query run outside `forTenant` (no company set) | **Catches it**, through the CONTROL cell "A sees its own rows", which fails on every readable table. | The source scan stops it being written: only `src/tenant.ts` may import `./db`, call `withDb` or set `app.tenant_id`. | The query returned 0 rows, even for A's own sales: it fails closed, it doesn't leak. Through `forTenant`, the same query returned A's three months. |
| 3. A tool query with no `org_id` in its WHERE clause | **Misses it.** Row-level security still hides B's rows, so no B marker appears and every cell passes. | **Catches it**: `public.customers has no org_id = $1 filter`. | `SELECT name FROM public.customers` through `forTenant` as A returned only `MatrixA` names. The query check flagged it. |

Also checked in the same run:

- **Every table with `org_id` (9, read from the catalog):** row-level security ENABLED and FORCED, with one `tenant_isolation` policy (ALL commands, role `public`, USING and WITH CHECK on `current_setting('app.tenant_id', true)`).
- **Fails closed:** as the connector, with no company set, or an empty one, every readable table showed 0 rows.
- **Every tool, called with company A's token**, never showed B's markers and did show A's. `create_order` with B's customer or B's product was refused, and B's 4 orders were untouched.
- **Lesson 19.10 gaps:**
  - The connector can reach no SECURITY DEFINER function, no view without `security_invoker`, and no materialized view. A control test plants one of each and the check finds them.
  - Neither role may TRUNCATE (`test/roles.test.ts`).
  - A real Postgres error carrying a marker was logged only as `list_orders failed: SQLSTATE 22P02`, with the marker in neither the log nor the tool result.
- **Reported, not assumed:**
  - `neondb_owner` has `rolbypassrls = true` on Neon. With no company set it still sees all 196 demo rows, so FORCE does not bind the owner, and only the connector (NOBYPASSRLS) is held by the policies. The seed script and the test helpers set the company anyway.
  - Before bug 1, the owner did not have the SET option on `stockroom_connector`. The test grants it inside its rolled-back transaction.
- **Speed:** from my machine one Neon connection takes about 2.5 s, and `forTenant` adds 3 round trips per tool call. So `vitest.config.ts` runs at most 3 files at once, with 60 s timeouts. Deployed, Hyperdrive sits next to Neon.
