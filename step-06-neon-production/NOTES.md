https://learn-mcp-step-06.hafiznaveedchuhan.workers.dev/mcp

# Step 06 notes: Neon in production

Screenshots: `claude.png` (Claude) and `chatgpt.png` (ChatGPT), both in this folder.

## What step 6 adds

- **Hyperdrive:** the Worker reaches Neon only through its `HYPERDRIVE` binding, as a least-privilege connector role.
- **Two new read tools:** `list_orders` (filters and cursor pagination) and `get_sales_summary` (totals by month, product or customer).
- **The first write tool:** `create_order`, validated and run in one transaction.
- **Row-level security** forced on every table that has an `org_id` column (migration 0007), with the company set per transaction by `forTenant()`.
- **Tests that prove it:** a data matrix, a query check, the lesson 19.10 gap tests, and three planted bugs.

## Roles

- **Owner (`neondb_owner`)** runs the migrations and the seed script. On Neon it has `rolbypassrls = true` (reported by `test/roles.test.ts`, not assumed). So FORCE does not bind it: with no company set it still sees all 196 demo rows.
- **Connector (`stockroom_connector`)** is the only role the Worker uses.
  - It is created in `db/migrations/0005_connector_role.sql` with `NOBYPASSRLS` (and no superuser, create-role or create-database power), not in the Neon console. A console-made role joins `neon_superuser` and gets BYPASSRLS.
  - It may SELECT the five business tables and `staging.flat_sales`, and INSERT only into `orders` and `order_items` (0006).
  - It has no UPDATE, DELETE or TRUNCATE, cannot change the schema, and needs no sequence grant (identity columns).
  - `test/roles.test.ts` fails if it ever gets BYPASSRLS.

## Hyperdrive

- **Config:** `f168e0165fef48a4af5ffa5e65dcb4fb` (binding `HYPERDRIVE` in `wrangler.jsonc`), created with `wrangler hyperdrive create ... --caching-disabled` from the connector's DIRECT (unpooled) string for branch step-06, as Cloudflare's Neon guide says. The string lives only in the Hyperdrive config. No connection string is kept in the Worker or as a secret.
- **Why pooling matters:** a Worker may not reuse a socket another request opened, so `src/db.ts` opens a new `pg` Client per call. Hyperdrive keeps the real connections to Neon open in its pool, so that is cheap.
- **Query caching is disabled.** The cache keys on the query text, not on the company set inside the transaction (`app.tenant_id`). The same SQL with the same `$1` could therefore be answered from a cache filled for another company (book lesson 19.9).
- **Locally:** `npm run dev` loads the Hyperdrive local connection string from the git-ignored `.env.local`. The tests build their own string with a random connector password per run.

## forTenant and FORCE row-level security

- **Migration 0007 covers all 9 tables with `org_id`.** For each one: `ENABLE` and `FORCE ROW LEVEL SECURITY`, and one policy `tenant_isolation`, `FOR ALL TO PUBLIC`, with `USING` and `WITH CHECK (org_id = current_setting('app.tenant_id', true))`.
- **It fails closed.** With no company set (NULL, or `''` on a reused session) no row matches.
- **`src/tenant.ts` `forTenant(ctx, fn)` is the only place a business transaction is opened.** It runs:
  1. BEGIN;
  2. `SELECT set_config('app.tenant_id', $1, true)`, with the company from `requireIdentity(ctx).orgId` (the verified token) as a parameter;
  3. the tool's queries;
  4. COMMIT, or ROLLBACK on any error.
- **The setting is transaction-local**, so it can't carry over to the next request on a pooled connection.
- **Every tool uses `forTenant`**, including `describe_schema`.
- **The queries in `src/queries.ts` still filter `WHERE org_id = $1`** (defence in depth).
- **The seed script and the owner-side test helpers set the company the same way.** They still work if the owner loses BYPASSRLS.

## The lesson 19.10 gaps and their tests

| Gap | How it is closed | Test |
|---|---|---|
| The company in every key | Every primary, foreign and unique key includes `org_id` | `normalized.test.ts` |
| Identical "not found" | `create_order` gives the same message for a missing customer/product and for another company's | `create-order.test.ts` (tenant isolation) |
| SECURITY DEFINER functions, non-invoker views, materialized views | None reachable by the connector, checked in the catalog. A control plants one of each and the check finds them | `leaks.test.ts` (b) |
| TRUNCATE (RLS doesn't apply to it) | Revoked from both roles (0005) | `roles.test.ts` |
| Hyperdrive cache | Query caching off (`--caching-disabled` on the config) | config setting, explained in `wrangler.jsonc` |
| Rows in logs and errors | `databaseError()` logs only the tool name and the SQLSTATE, never the message or detail. The model gets a fixed message | `leaks.test.ts` (d): a real 22P02 error carrying a marker; the marker is in neither the log nor the result |

## Which check catches which bug

From the test run of 2026-12-06 (`npm test`: 13 files, 132/132 passed, 424 s).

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
- **Reported, not assumed:**
  - `neondb_owner` has `rolbypassrls = true` on Neon, so FORCE does not bind the owner, and only the connector (NOBYPASSRLS) is held by the policies.
  - Before bug 1, the owner did not have the SET option on `stockroom_connector`. The test grants it inside its rolled-back transaction.

## list_orders: cursor design

- **Keyset pagination:** newest first, ordered by `(order_date, order_id)`, never OFFSET. A page never repeats or skips a row, even when dates are equal.
- **One extra row:** the query fetches `limit + 1` rows. If the extra row comes back there is another page, and `next_cursor` is returned; otherwise it is `null`.
- **Page size:** `limit` is 1 to 25, default 10.
- **The cursor is opaque:** base64url of `{ d: last order_date, id: last order_id, f: filter fingerprint }`. The internal `order_id` stays inside the cursor, not in the rows.
- **The fingerprint (FNV-1a of from/to/customer/product)** stops a cursor from one search being reused with different filters. A bad or mismatched cursor returns a clear error that says to start again without it.
- **A cursor can't reach another company's rows.** Whatever it says, the query still filters `org_id = $1`, under row-level security.
- **Filter matching:** customer and product filters are case-insensitive "contains" matches. `%`, `_` and `\` are escaped, so they match literally.

## create_order: one transaction, price copied

Inside `forTenant`'s single transaction:
1. `pg_advisory_xact_lock(60606, hashtext(org))`, so two orders for the same company can't take the same number;
2. the next number `SO-<year>-<NNNN>`;
3. INSERT…SELECT of the header, only if the email is this company's customer;
4. INSERT…SELECT of each line, only if the product is in this company's catalog, with `unit_price` copied from `products.price` at that moment (never an input);
5. COMMIT. Any error, including an unknown product on a later line, ROLLs BACK everything, so no half order and no used-up number.

Other rules:
- The input schema is strict: 1 to 20 lines, quantity 1 to 1000, each product once, and the date not in the future (UTC).
- Annotations: readOnly false, destructive false, idempotent false, openWorld false.
- A later catalog price change never touches old orders.

## Test results

- **Final run:** 13 files, **132/132** passed in 424 s. `npm run typecheck` is clean.
- **The connection to Neon is slow from my machine.** Opening one connection takes about 2.5 s, and `forTenant` adds 3 round trips per tool call. So `vitest.config.ts` runs at most 3 files at once with 60 s timeouts, and the heaviest tests have longer limits, each commented with its measured time.
- **Earlier runs failed only on the network**, never on a wrong result. There were timeouts, and errors such as `proxy request failed, cannot connect to the specified address` and `Connection terminated unexpectedly`, also in tests Phase D didn't touch.
- **Migration 0007** is applied to step-06-dev (`npm run db:migrate:dev`) and to step-06.

## Live check

- Rosa's company was seeded with the demo data: 100 orders, revenue 1,264,920.
- In Claude: created **SO-2026-0101** (total 5,350).
- In ChatGPT: created **SO-2026-0102**.

## Honest notes

- **(a)** Branch step-06 was created from production by mistake. Migrations 0001 to 0007 rebuilt the schema on it.
- **(b)** The step-06 connector password was printed by npm's `npm notice run` line, which echoes the script's command. It was rotated at once (new password set as the owner, Hyperdrive updated with `wrangler hyperdrive update`), and wrangler is now run with `node` directly so npm cannot echo it. The step-06-dev password was also rotated after its temp file was open in an editor tab that Claude Code could see.
- **(c)** `create_order` needs the customer's email, but no tool lists customer emails yet.
- **(d)** The `DATABASE_URL` secret was never set for step 06. The Worker reaches Neon only through Hyperdrive.
- `compatibility_date` is `2026-12-04`, not the creation date (2026-12-05), because the pinned workerd supports dates only up to 2026-12-04.

## Four questions

1. **What does this step do?** Step 6 makes the step-5 sales server ready for real clients: the Worker reaches Neon only through Hyperdrive, as a least-privilege connector role, and adds `list_orders`, `get_sales_summary` and the first write tool, `create_order`. Postgres itself now keeps companies apart with forced row-level security.

2. **One design decision and why.** The connector role is created in a SQL migration (0005) with `NOBYPASSRLS`, not in the Neon console, because a console role joins `neon_superuser` and skips every policy. A test fails if `rolbypassrls` ever becomes true.

3. **One thing Claude proposed that I changed.** Claude planned to plant bug 1 by editing migration 0007. I made all three planted bugs permanent tests that plant the bug inside a rolled-back transaction, because editing an applied migration breaks the checksum and the proof would disappear once the bug was removed.

4. **Where the company comes from, and which test proves isolation.** Only from the verified OAuth token (`orgId` from `requireIdentity`). `forTenant` sets it with `set_config('app.tenant_id', $1, true)` inside each tool call's transaction, and no tool takes a company id. `test/data-matrix.test.ts` acts as company A against every `org_id` table from the catalog and never sees or writes B's rows (with controls), and `create-order.test.ts` shows Ben gets the identical "not found" for Rosa's product.

## Reflection

- **Learned:** Row-level security only protects you when it is forced, the role cannot bypass it, and the company is set inside the same transaction; and a test has to prove it, including showing the bug the matrix cannot catch.
- **Hard:** Handling secrets on Windows: npm printed a connector password, so I rotated it at once and moved to setting passwords from a script with the password only in a variable, and running wrangler with node.
- **Next on my own:** How Hyperdrive pools and keeps connections in production, and a safe tool that lists customers so `create_order` does not need the user to know an email.