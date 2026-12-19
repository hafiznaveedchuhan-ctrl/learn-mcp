# TENANCY.md: how the Stockroom sales server keeps companies apart

> **Status (step 11):** copied from step 10 for step 11 (step 09 copied it from step 08); the decisions are unchanged. Step 09 added MCP Apps widgets and step 10 skills on the same tools, under the same rules. Where this record names branch `step-07`, read this step's own branches (`step-09`; dev and tests reuse step 08's `step-08-dev` and `step-08-test`, because the Neon free plan is at its 10-branch limit).
>
> **Original status (step 07):** decision record for step 07, written in Phase B (README prompt 2) before any step-07 code changes. Drafted with Claude; **review it and make every decision your own** before you commit. Sections marked *(Phase X)* are filled in when that phase is built.

**The ask.** Stockroom serves many small distributors on a shared plan and one large retailer that insists on its own database. One deployment must serve them all, and one leak between them ends the business.

**The two test companies** (fictional data only):

| Company | Person | Tier |
|---|---|---|
| Karachi Traders | Rosa | shared |
| Lahore Supplies | Ben | enterprise (dedicated database) |

---

## 1. Three ways to keep tenants' data apart

Book lesson [19.7](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/), and [Neon: multitenancy](https://neon.com/docs/guides/multitenancy).

- **Pool** (shared schema with row-level security): every company's rows live in the same tables, each row carries `org_id`, and forced RLS shows a transaction only the rows of the company set in `app.tenant_id`.
- **Bridge** (a schema per company): the same database, but each company gets its own copy of the tables in its own Postgres schema (`tenant_abc.orders`), chosen with `search_path`.
- **Silo** (a database, or a Neon project, per company): each company gets its own database, so its rows are never in the same tables or catalog as anyone else's.

| | Pool: shared schema + RLS | Bridge: schema per company | Silo: database / Neon project per company |
|---|---|---|---|
| **Isolation** | Logical. It relies on forced RLS, the connector role having no BYPASSRLS, the company being set per transaction, and `org_id` in every key. One missing guard is a cross-tenant leak, so it needs the tests in section 6. | Better: one wrong `search_path` or a hard-coded schema name still reaches another company. RLS is usually dropped, so there's one guard instead of two. | Strongest. Another company's rows aren't in the database at all. A bad query can only see its own company. |
| **Cost** | Lowest. One database and one Hyperdrive config, whatever the number of companies. | Low. One database, but the catalog grows with every company (tables × companies). | Highest. One database (or project) and one Hyperdrive config per company. Neon Free limits projects and branches, so this doesn't scale on a free plan. |
| **Migrations** | Run once. Every company changes together. | Run once per schema (N times). One schema can fall behind. | Run once per database (N times), over N connections. One database can fall behind (drift), so you need a migrate-all script. |
| **Noisy neighbours** | All companies share one compute. One company's heavy import slows everyone, so you need per-company limits. | The same as pool: shared compute. | Solved with a separate Neon project (its own compute). NOT solved by a second database on the same branch (section 2). |
| **Backups and restore** | One point-in-time restore covers every company. Restoring one company means a careful partial copy by `org_id`. | One restore covers all. One schema can be dumped and restored on its own. | Each company is restored on its own, without touching the others. |
| **Compliance** | Hard to prove "our data is separate" to a strict auditor. Data residency is the same for everyone. | A little easier to show, but still the same database, region and keys. | Easiest. Its own database, and with its own project, its own region, keys and deletion ("close the company" = drop its database). |
| **Onboarding a company** | One row (`organization` in D1, plus its business rows). Instant. | Create a schema and run the migrations in it. | Create a database (or project) and a Hyperdrive config, run the migrations, and register the binding. Slow, and an operator task. |
| **Code complexity** | One code path. | `search_path` per request: easy to get wrong with pooled connections. | A tenant router that picks the connection per company. Tools must not know about it. |

## 2. The decision

1. **Pool for most companies (the "shared" tier).** Every small distributor (Karachi Traders) uses the shared tables in Neon database `neondb` on branch `step-07`, through the `HYPERDRIVE` binding, with forced RLS and the company set per transaction by `forTenant()`. This is what step 06 built and proved with the data matrix.
2. **Silo for the "enterprise" tier.** A company that pays for it, or must comply (Lahore Supplies), gets its own Neon database `stockroom_enterprise`, through its own Hyperdrive config (binding `HYPERDRIVE_ENTERPRISE`), with the same numbered migrations.
3. **No bridge.** A schema per company has the migration cost of a silo without its isolation or restore benefits. Our two real needs ("cheap for many" and "separate for one") are met by pool and silo.
4. **One tenant router hides the tier.** Tools call `forTenant(ctx, fn)` exactly as in step 06. Only the router, inside `src/tenant.ts` / `src/db.ts`, knows which Hyperdrive binding a company uses *(Phase D)*.
5. **RLS stays on in the dedicated database too.** It holds one company, so RLS isn't the main guard there. But it keeps the schema identical (the same migrations), and if a second company were ever routed there by mistake, it still couldn't see the first one's rows.

### The trade-offs of our dedicated tier: a second database on the same branch

On Neon's Free plan the project is already at 10/10 branches (`main` and branches for earlier steps, plus `step-07`, `step-07-dev` and `step-07-test`). So the enterprise database is a **second Postgres database on the `step-07` branch**, not its own branch or project. To be honest about what that does and doesn't give:

| What it gives | What it does NOT give |
|---|---|
| Separate catalogs: Postgres can't query across databases, so no SQL in `neondb` can read `stockroom_enterprise`, or the reverse. | **Separate compute.** Both databases run on the same branch compute, so a noisy neighbour still slows Lahore Supplies. |
| Its own Hyperdrive config, so its traffic and metrics are counted separately in Cloudflare. | **Separate backups.** A point-in-time restore of branch `step-07` rolls back BOTH databases together. |
| The same migrations, applied by one script to every tenant database *(Phase D)*. | **Separate credentials.** Postgres roles belong to the whole branch, so `stockroom_connector` and its one password open both databases. A leaked connector password exposes both. |
| A clean "close the company" path: drop the database. | **Separate region or keys** for data residency. It's the same project and region. |

**For a real enterprise client** the silo would be its **own Neon project** (its own region, compute, backups, roles and keys) with its own Hyperdrive config. Our router doesn't change for that: only the Hyperdrive config the binding points at changes. This bootcamp's second database is a teaching stand-in for that, chosen to stay on the free plan.

### Where the tenants table lives: D1 *(built in Phase D)*

The table that says which tier and which Hyperdrive binding a company uses (`tenant`: organization id, tier, binding name) lives in **D1**, beside Better Auth's `organization` and `member` tables, not in Neon:

1. **Chicken and egg.** To know which Neon database to connect to, the server must already know the tier. If the tier lived in Neon, we'd have to connect to the shared database first, even for an enterprise company.
2. **No extra round trip.** It's read in the same D1 query that already re-checks membership and role on every request.
3. **It is account data, not business data.** AGENTS.md keeps D1 for auth and account data, and Neon for business records.

Two guards come with it:
- **It fails closed.** A company with no tenant row is refused (403), never quietly treated as shared.
- **The binding name must be on a fixed allowlist in code** (`HYPERDRIVE`, `HYPERDRIVE_ENTERPRISE`), so no value in the table can make the Worker open some other binding.

### How the router works *(built in Phase D)*

- **The one list:** `src/tenant-databases.ts` lists every tenant database: its Hyperdrive binding, its tier and its Neon database (`HYPERDRIVE` → shared → `neondb`; `HYPERDRIVE_ENTERPRISE` → enterprise → `stockroom_enterprise`).
- **Routing:**
  - `resolveTenant` reads the company's tenant row from D1.
  - `routeFor(tier, binding)` accepts the binding only if it is on the list **and** listed for that tier. Anything else gets a 403.
  - `forTenant` opens that binding, sets `app.tenant_id`, and runs the tool's queries. This is the same code on both tiers.
  - A context with no checked database is refused, never sent to the shared database.
- **Migrations:** `npm run db:migrate-all:<branch>` (`scripts/migrate-all.ts`) applies the same numbered files to every database on the list, and stops at the first failure. The old single-database `db:migrate:*` scripts are gone, so there's no way left to migrate only one database.
- **Tier changes:** only an operator changes a tier. `node scripts/set-tier.ts <orgId> <tier> [--remote]` prints the D1 command. **Set the tier before a company has data:** changing it doesn't move rows between databases, so a company moved later would stop seeing the rows it already has. Copying a company's data between tiers isn't built in this step.

## 3. Where the tenant comes from

Book lesson [18.10](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/where-the-tenant-comes-from/).

- **The company comes from the verified access token only.** Its `org_id` claim is chosen when the user connects (the company picker), and a token speaks for that one company for its whole life. To work in another company, the user reconnects. **There is no switch-company tool.**
- **No tool, resource or prompt takes an `org_id`, user id or company name as input.** The input schemas are checked for this by a test *(Phase C)*.
- **Every request is re-checked against D1:** membership and current role, and the tier from Phase D. So a removed member, or a demoted admin, loses access on the very next call, even with a token that hasn't expired (lesson [18.14](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/a-companys-life/)).
- **Membership decides** which company's data a call may touch; **the role decides** what it may do there (admin-only tools).

## 4. Every place the server touches company data, and how each gets the tenant context

Today means the state after the Phase A copy (= step 06). Plan means the phase that changes it.

### Tools (MCP)

| Tool | Data | How it gets the company today | Plan |
|---|---|---|---|
| `describe_schema` | Neon (catalog only, no rows) | `forTenant(ctx)` → `requireIdentity(ctx).orgId` | Routed by tier (D) |
| `answer_business_question` | Neon sales rows | `forTenant(ctx)`; SQL in `src/queries.ts` with `$1 = org_id`, under forced RLS | Routed by tier (D) |
| `compare_designs` | Neon `staging.flat_sales` and normalized tables | `forTenant(ctx)` | Routed by tier (D) |
| `list_orders` | Neon orders (keyset cursor) | `forTenant(ctx)`; the cursor never carries a company, and the query still filters `org_id = $1` | Routed by tier (D) |
| `get_sales_summary` | Neon sales rows | `forTenant(ctx)` | Routed by tier (D) |
| `create_order` | Neon INSERT into orders and order_items | `forTenant(ctx)`; one transaction; RLS `WITH CHECK` | Routed by tier (D) |
| `list_company_members` (admin) | D1 `member` + `user` | `requireIdentity(ctx).orgId` and `.role`, passed to `listCompanyMembers(orgId)` | Unchanged |
| `list_my_companies` | D1 `member` + `organization` for the caller's own user id | `requireIdentity(ctx).userId`; the current company = `ctx.orgId` | **Built (E).** Names and roles only, never company ids; says "reconnect to switch". No switch tool |
| `get_company_settings` | Neon `company_settings` (RLS), cached in KV | `forTenant(ctx)`; KV key `tenantKey(ctx, "settings")` = `org:<orgId>:settings` | **Built (E).** Any member. No row = the defaults (PKR, July, 0) with `is_default: true` |
| `update_company_settings` (admin) | Neon `company_settings` (one upsert), then KV delete | admin check from `ctx.role`; `forTenant(ctx)` | **Built (E).** The KV key is deleted only after COMMIT; a failed save never touches the cache |
| `invite_member` (admin) | D1 `invitation`, written through Better Auth's adapter | `organizationId = ctx.orgId`, `inviterId = ctx.userId` | **Built (E).** Lower-case email, `pending`, 48 h expiry; returns an accept link (no email is sent) |
| `remove_member` (admin) | D1 `member` (one atomic DELETE) + `invitation` (cancel), in one batch | only members of `ctx.orgId` | **Built (E).** Never yourself; never the last admin, even in a race (section 5) |

### Resources and prompts
- **None.** The notes resources and the prompts of steps 2 to 4 were removed in step 05, when the notes became sales data. So nothing can leak through `resources/read` or `prompts/get`.
- The cross-tenant suite still checks that both lists are empty for both companies, and that reading a guessed `note://` or `order://` URI fails *(Phase F)*.
- When later steps add resources, any result that depends on the caller must be returned with `cacheScope: "private"`.

### Stores and bindings

| Store | What it holds | Tenant scoping |
|---|---|---|
| **Neon, shared** (`neondb`, binding `HYPERDRIVE`) | Shared-tier business rows. 9 tables have `org_id`: `public.categories`, `products`, `customers`, `orders`, `order_items`, `staging.flat_sales`, `sales_1nf`, `orders_2nf`, `order_lines_2nf` | ENABLE + FORCE RLS (0007); `app.tenant_id` set per transaction by `forTenant` only; the company in every key; the connector role NOBYPASSRLS; Hyperdrive query caching OFF |
| **Neon, enterprise** (`stockroom_enterprise`, binding `HYPERDRIVE_ENTERPRISE`) *(Phase D)* | Lahore Supplies only | The same migrations and policies; reached only through the router |
| **D1** (`learn-mcp-step-07-auth`) | Users, sessions, OAuth clients, organizations, members, invitations; `tenant` from Phase D | Every query is filtered by `organizationId` from the verified token, or by the caller's own `userId` |
| **Workers KV** (`SETTINGS_CACHE`, Phase E) | Cached company settings, 60 s TTL | Keys built only with `tenantKey(ctx, ...)` → `org:<orgId>:settings`. Never a bare key (a test lists every key). A cached value is checked with the settings schema before it is trusted |
| **Hyperdrive** | The connection pool | Query caching OFF on every config: the cache keys on the SQL text, not on `app.tenant_id` (lesson 19.9) |

### Logs and errors

| Place | What is logged today | Plan |
|---|---|---|
| `src/server.ts` `databaseError()` | `<tool> failed: SQLSTATE <code>`, never the message or detail (which can hold row values) | Add the `org:<orgId>` field through `tenantLog(ctx, ...)` (C), and the database label `shared`/`enterprise`, never a string (D) |
| `src/db.ts` pg client error | `error.message` only | Unchanged (no row data in connection errors); add the label (D) |
| Tool results to the model | Fixed messages; user-typed text wrapped as «data» | Unchanged; the same "not found" for missing and other-company rows |

### Background work (later steps)
Steps 11 to 15 will use the Phase C helpers:
- Durable Objects are named with `tenantObjectName(ctx)` → `org:<orgId>:user:<userId>`.
- Queue messages, Workflow params, tasks and events carry a `TenantEnvelope { orgId, userId, requestId }`, and the handler re-checks membership and role before each consequential action.

### Owner-side scripts (run by a person, not the Worker)
- `scripts/seed.ts`, `seed-company.ts` and `query.ts` use the OWNER role from git-ignored env files, and set `app.tenant_id` for the company they work on.
- `seed-company.ts` takes an org id as a command-line argument. That's an operator action on the person's own machine, not a tool input.
- **Known gap:** `query.ts` and `seed-company.ts` print Postgres error messages, which can contain row values. That's acceptable for a developer's own dev branch; it's never used by the Worker.
- `migrate-all` *(Phase D)* migrates every tenant database and prints only labels and database names.

## 5. Company life cycle and sign-in

- **Create.** Every new user gets a personal company and is its admin (step 04). From Phase D, a `tenant` row with tier `shared` is created with it. Only an operator changes a tier, never a tool.
- **Invite and accept** *(built in Phase E)*. An admin calls `invite_member`. It writes the invitation through Better Auth's database adapter (company = `ctx.orgId`, inviter = `ctx.userId`, lower-case email, `pending`, 48 h) and returns an `accept_url`. The admin shares the link. The invitee opens `/accept-invitation`, signs in, and the page calls Better Auth's own accept endpoint with their session. It adds them only to the invitation's company, and marks the invitation `accepted`, so it works once.
- **Work in another company.** Reconnect and pick it in the company picker. There is no switch tool.
- **Remove** *(built in Phase E)*. An admin calls `remove_member`. The removed person's next call is refused (403), because membership is re-checked on every request, and their pending invitations to that company are cancelled.
  - **You can't remove yourself.**
  - **The last admin can't be removed.** The rule lives inside ONE atomic D1 `DELETE` ("delete this row only if it is not an admin, or another admin remains"). A check in code followed by a separate delete would let two admins who remove each other at the same moment both succeed, leaving no admin. D1 runs statements one at a time, so the atomic version can't. Test 14 runs that race.
  - **Not a member** gets the same answer whether the email belongs to someone in another company or to nobody at all. Only the caller's own company is searched, so the answer can't reveal whether an address is registered elsewhere (test 14 compares the two texts).

### Settings cache (Phase E)

- Neon is the source of truth; KV keeps a copy for 60 s (KV's minimum TTL).
- `update_company_settings` deletes the key only after the transaction commits.
- **Known limits, both bounded by the 60 s TTL:**
  1. KV is eventually consistent between Cloudflare locations, so another location may show the old values for up to about a minute.
  2. A reader that loaded the old row just before an update committed can put it back into KV just after the delete.
- If the KV delete itself fails, the tool still reports the save (it is committed) and says that old values may show for up to a minute. The log line has the company and no values.
- **Close.** Not built in this step. For a shared company, delete its rows by `org_id`; for an enterprise company, drop its database and Hyperdrive config.

### Limit: invitations need a verified email *(built in Phase E)*

> **The server sends no email.** `invite_member` returns a link; the admin shares it themselves. Step 04 also turned on email-and-password sign-in **without email verification**, so a user's `emailVerified` is false unless someone sets it.
>
> **The rule:** an invitation is accepted only by a signed-in user whose email equals the invitation's email **and** whose `emailVerified` is true. Better Auth enforces it (`requireEmailVerificationOnInvitation: true` in `src/auth.ts`), along with "still pending", "not expired" and "works once". Matching the typed email alone would let anyone who signs up with that address join the company.
>
> **Proved by `test/company.test.ts`** (run 2026-12-06, 169/169):
> - a verified user with a matching email joins the invitation's company only (tests 7 and 12);
> - a different email is refused (8);
> - an unverified matching email is refused, then accepted once verified (9);
> - an expired invitation is refused (10);
> - a second accept, by the same or another user, is refused (11).
>
> The tests check that each refusal is not OK and that no member row appears. They don't pin Better Auth's error wording, which can change between versions.
>
> **Consequence:**
> - The tests mark their users verified in the test D1.
> - For the live demo, the learner marks Rosa's and Ben's users verified by hand with a `d1 execute --remote` command (Phase G).
> - A real deployment needs email verification (Better Auth's `sendVerificationEmail`) or single sign-on before invitations are usable.

### Per-company single sign-on (README prompt 6): SKIPPED

Prompt 6 is optional and **was not built in this step**. Linking a company's own OIDC provider with Better Auth's SSO plugin is how a real enterprise client (Lahore Supplies) would sign its staff into the right company, and it would also remove the email-verification limit above for that company. It's recorded here so the gap is visible.

## 6. Proof: the cross-tenant suite *(step 07 run, kept as the record; step 08 re-runs it at the Phase A exit gate)*

`test/tenancy/` (5 test files, 23 tests) runs with `npm test`. Each file builds its own fresh pair of companies through the real sign-up, company and OAuth flows:
- **Karachi Traders:** shared tier, `stockroom_test`; Rosa is admin, Sam is a member.
- **Lahore Supplies:** enterprise tier, `stockroom_test_enterprise`; Ben is admin, Lee is a member.

Every attack runs in both directions.

**Run:** 2026-12-06, `npm test` → Test Files 21 passed (21), Tests 192 passed (192), Duration 918.48 s. First run, no reruns. Every row below passed in that run.

| # | Attempt | Direction | Expected | Result | Test |
|---|---|---|---|---|---|
| 1 | Every read tool as A (describe_schema, all 10 business questions, 3 comparisons, 3 summaries, list_orders) | K→L, L→K | B's markers never appear; A's do (control) | Passed | tools T1 |
| 1a | Guessed order filters (B's customer and product names) and a **forged cursor** pointing at B's real order | both | Only A's orders; a broken cursor gets the fixed message | Passed | tools T2 |
| 1b | create_order with B's customer or B's product | both | Refused with the same text as a made-up one; B's order count unchanged | Passed | tools T3 |
| 1c | list_company_members, list_my_companies, get/update_company_settings, remove_member and invite_member aimed at B | both | No B people, names or ids; B's settings unchanged; "not a member" for B's admin; an invitation goes to A only, and an extra `organizationId` is refused | Passed | tools T4 |
| 1d | The tool list | — | Exactly the 12 tools covered above | Passed | tools |
| 2 | resources/list and prompts/list | both companies | No resources and no prompts | Passed (an empty list or "method not found" -32601; the filtered run output didn't show which) | surfaces S1 |
| 2b | Guessed URIs (`note://`, `order://`, `ui://`, the other company's KV key as a URI) and prompt names | both | An error, nothing of B in it | Passed | surfaces S2 |
| 3 | KV: a sentinel in `org:<B>:settings`, then A reads and updates its settings | both | A never sees the sentinel; only A's key is cleared; B's entry stays byte for byte; every key matches `org:<id>:settings` | Passed | surfaces K1 |
| 4 | RLS, query with **no WHERE**, as the connector, on `stockroom_test` (7 readable `org_id` tables) | Karachi, Lahore, no company | Karachi sees only Karachi (control); Lahore and no company see nothing | Passed | database D1 |
| 4b | The same on `stockroom_test_enterprise` | Lahore, Karachi, no company | Lahore sees only Lahore (control); Karachi and no company see nothing | Passed | database D2 |
| 5 | A token signed with the server's keys for the company the user is NOT in, and the picker's set-active for it | both | 403, no tool runs; set-active refused | Passed | authority A1 |
| 6 | The next call after `remove_member` (same token) | Karachi (Sam), Lahore (Lee) | 403 on 3 tools; the admin still gets 200 | Passed | authority A2 |
| 7 | Data location: real tenant contexts, checked by the detector `probeRouting` | both companies | Karachi reaches and writes in `stockroom_test`; Lahore in `stockroom_test_enterprise` | Passed | database D3 |
| 7b | After real writes through the tools, owner counts in every `org_id` table of both databases | both | 0 rows in the other database; own database has 5 orders and 1 settings row | Passed | database D4 |
| 8 | **Planted bug:** a router that ignores the tier (everyone goes to the shared database), passed to `resolveTenant`'s test seam | Lahore | The SAME detector (`probeRouting`) reports the leak, and every Lahore count in `stockroom_test` is 0 afterwards (the rollback is proven) | Passed (the detector fired) | planted P2 |
| 8a | The real router, checked by the same detector | both | No problems | Passed | planted P1 |
| 8b | The seam can't be reached from production | — | In `src/`, `resolveTenant` is called once (`index.ts`) with 3 arguments; no `src` file imports test code or names the planted router | Passed | planted P3 |

**The test seam (Phase F's only change to `src/`).** `resolveTenant(db, claims, requestId, route = routeFor)`:
- Production uses only the default: its only caller passes three arguments.
- No flag, header, token claim or stored value can choose a router.
- The planted router lives only in `test/tenancy/planted-router.ts`, which Wrangler never bundles.
- P3 fails `npm test` if that ever changes.

## Step 11: per-user state in Durable Objects

- **One object per user per company.** The `UserState` Durable Object (`src/user-state.ts`) holds a user's draft order and their write calls in the last minute. Its name is `tenantObjectName(ctx)` = `org:<orgId>:user:<userId>`, built only from the verified token (`src/user-state-client.ts`). No tool takes a company or user id, so a model can't reach another user's draft or counter, and the same person in two companies has two separate objects (`test/user-state.test.ts` U-1, `test/draft-tools.test.ts` D-5).
- **The order is still a business record in Neon.** `submit_draft` writes it through `forTenant` with create_order's own checks, so another company's customer or product is refused exactly as before. It stores the draft's id with the order (`db/migrations/0013`), so a retry never makes a second order (D-2).
- **Rate limit per user, checked first.** Every write tool asks the user's own object for a slot before doing anything: at most 20 write calls per minute per user. One object takes one call at a time, so simultaneous calls can't slip past (U-2). If the object can't be reached, the write is refused.

## Step 12: queue messages and authority at run time

- **The envelope, never the CSV, names the company.** `bulk_import_orders` (`src/server.ts`) refuses any header but `customer_email,order_date,product,quantity`, so a file can't carry an `org_id`, company or user column (`test/import-tool.test.ts` I-2). Each queue message carries the tenant envelope (`orgId`, `userId`, `requestId`) copied from the verified request by `newEnvelope()`.
- **The consumer re-checks the person before every batch.** `handleImportMessage` (`src/import-consumer.ts`) calls `resolveEnvelope()`, which runs the same D1 membership query as `resolveTenant()`. If the importer was removed, or is no longer an admin, the import is marked `refused` with a reason, and this and every later batch write nothing (`test/tenancy/import-authority.test.ts` R-1, R-2). The refusal itself is written as the least role (`member`), and can only change that user's own running import.
- **Row-level security applies to the consumer too.** Each batch runs in one `forTenant()` transaction for the envelope's company, and the import must belong to that company AND that user. A message for company B carrying company A's import id writes nothing anywhere (T-1). Both new tables (`imports`, `import_row_errors`, migration 0014) have forced RLS, and the connector can't DELETE or TRUNCATE them (`test/import-consumer.test.ts` C-7).
- **Same answer for "not yours" and "doesn't exist".** `get_import_status` with another company's import id returns the same "No import … in your company" as an unknown id (T-2).
- **The tier still decides the database.** An enterprise company's imported orders land only in its own database (T-3).
- **Delivery is at least once, so writes are idempotent.** A row already settled is skipped; each order stores `(source_import_id, source_import_row)` under a unique index; failures are inserted with `ON CONFLICT DO NOTHING`. Progress is counted from Neon, never from a counter (C-2). After 3 retries a message goes to the dead-letter queue, whose consumer marks its unsettled rows failed so the import still finishes (C-4).
- **Queue names carry the step number** (`learn-mcp-step-12-order-imports` and `...-dlq`), so a later step's Worker can't consume these messages.

## Step 13: Workflow runs and authority at publish time

- **The run carries the envelope, never the input.** `start_sales_report` (`src/server.ts`) takes only a `year`. It records the run in `public.sales_reports` (migration 0015) for the caller's company, then starts one `SalesReportWorkflow` instance (`src/report-workflow.ts`) with the same id. The params hold the tenant envelope (`orgId`, `userId`, `requestId`) from the verified request (`newEnvelope()`).
- **The starter is re-checked before every data step.** `asStarter()` calls `resolveEnvelope()` in D1 before "record run", every "read page N", "save report" and "publish". If the starter was removed, the run ends as `refused` with a reason, and that step reads and writes nothing more.
- **The approver is re-checked right before publishing.** `approve_report` is admin-only (403 for members), but the event can wait in the run for minutes or days. So the "check authority" step re-checks, in D1 and at that moment, that the approver is STILL an admin of this company, that the starter is still a member, and that the event's `orgId` equals the run's own. If any check fails, the report is `refused`, not published (`test/tenancy/report-authority.test.ts`: R-1 demoted approver, R-2 removed starter, T-2 wrong company in the payload).
- **Row-level security applies inside the Workflow too.** Every step runs in one `forTenant()` transaction for the envelope's company. `sales_reports` has forced RLS, and the connector may SELECT, INSERT and UPDATE it, never DELETE or TRUNCATE.
- **Same answer for "not yours" and "doesn't exist".** `get_report_status` and `approve_report` with another company's run id return the same "No report run … in your company" as an unknown id. No event is sent, and the Workflow is never asked about it (T-1, both directions).
- **Replays are safe.** A step can run twice (a retry, or a replay after a restart). The run row is inserted `ON CONFLICT DO NOTHING`, every stage change names the stage it moves from, and `pages_read` only grows. Each page step returns small sums in whole cents, never rows (`test/report-workflow.test.ts` W-2, W-4).
- **No internals leak.** When the instance has errored, `get_report_status` shows a fixed sentence, never the engine's error text (W-5).
- **The tier still decides the database.** An enterprise company's run row is only in its own database (R-2).
- **Names carry the step number** (Worker `learn-mcp-step-13`, Workflow `learn-mcp-step-13-sales-report`), so a later step never touches these runs.

## Step 14: tasks, cancellation and authority while waiting

- **The task id IS the run id.** `generate_sales_report` (`src/server.ts`) records the run in `public.sales_reports` for the caller's company first, then starts the `SalesReportWorkflow`, so `tasks/get` finds the task the moment it is created. A client without the Tasks extension gets a plain `run_id` and uses `get_report_status`; both read the same row.
- **One place knows the Tasks extension.** `src/tasks.ts` serves `tasks/get`, `tasks/update` and `tasks/cancel`. Every one of them calls `ownedTask()`, which reads the row through `forTenant()` for the company and user in the verified token. Another company's task, an unknown id and a malformed id all get the SAME error, `-32602 "Task not found"` (`test/tenancy/task-isolation.test.ts` T-1, both directions). The task id from the client is only ever a lookup key inside the caller's own company.
- **Inside one company, who may do what.** The starter may read, answer and cancel. A company admin may read and cancel (for example a stuck task), but never answer the starter's confirmation. A teammate who didn't start it gets "Task not found" for all three (T-2).
- **Cancel stops the work, not just the label.** `tasks/cancel` terminates the Workflow instance first, then marks the row `cancelled` (only from `reading` or `awaiting_confirmation`). Nothing is read, saved or published after it (`test/report-tasks.test.ts` TK-4). A finished task can't be cancelled (TK-7).
- **Authority while it waits in input_required.** A report over 12 months waits for the starter's confirmation (`step.waitForEvent`, 1 day). The answer comes through `tasks/update`, carrying the `orgId` and `userId` from the token. The "check confirmation" step then re-checks in D1, at that moment, that the answer is from the SAME company and user who started the run and that the starter is STILL a member. If not, the run is cancelled with a reason, not continued (R-1). A removed user's own calls are refused at sign-in before any task code runs (R-2). Nobody confirming within the day also cancels it (TK-6).
- **Row-level security is unchanged.** Migration 0016 only adds columns (period, estimate, status message, updated_at) and two stages to `sales_reports`; the forced RLS policies and the connector's grants (no DELETE, no TRUNCATE) stay the same. Every step-14 write names the stage it moves from, so a replayed step changes nothing (`test/report-workflow.test.ts` W-4 replays all of them on a published run).
- **Live check (2026-12-17).** Ben's company (enterprise database) and Rosa's company (shared database) each ran an 18-month report. Each company's rows held only its own run, in its own database.
- **Names carry the step number** (Worker `learn-mcp-step-14`, Workflow `learn-mcp-step-14-sales-report`, queues `learn-mcp-step-14-order-imports` and `-dlq`), so step 13's runs are never touched.

## Step 15: events, subscriptions and authority at delivery time

- **An event is written by its company's own transaction.** `create_order` and `submit_draft` write the order and its `order.created` row (plus `sales.threshold_reached` when the month reaches the company's threshold) in ONE `forTenant()` transaction, into `public.event_outbox` (migration 0017). `org_id` comes from the verified token; the insert is `(org_id, ...) SELECT $1, ...`, so the query check proves the company is `$1`. A rolled-back order leaves no event (`test/events.test.ts` EV-3).
- **Both new tables are ordinary business tables.** `event_outbox` and `event_subscribers` carry `org_id` with FORCED row-level security and the one `tenant_isolation` policy. The connector may SELECT, INSERT and UPDATE the outbox, never DELETE or TRUNCATE it. It may DELETE subscriber rows (unsubscribe, a member who left). The data matrix, the no-WHERE check, the router check and the query check all cover them (17 business tables; 15 in each tenant database).
- **Reading events: only your own company.** `events/poll` and `list_recent_events` read the outbox through `forTenant()`. A cursor is only a position in the caller's own rows: even "from seq 0", or a cursor another company's poll gave out, returns only the caller's company's events. Subscriptions take NO arguments, so no request can name another company (`test/tenancy/events.test.ts` TE-1 and TE-3, both directions; EV-6 refuses `arguments: { orgId }`).
- **Subscriptions live with the user they belong to.** A webhook's URL and secret are stored ONLY in that user's `UserState` Durable Object, named `org:<orgId>:user:<userId>` from the verified token. The company's subscriber directory (`event_subscribers`) lists only WHO subscribed, so a company-wide event can find its subscribers. The subscription id is deterministic over (company, user, URL, event), so subscribing again refreshes the same one.
- **The queue message carries the envelope, never the payload.** Each message is `{ eventId, orgId, userId, requestId }`. The consumer (`src/event-consumer.ts`) runs as the events SERVICE identity, `service:events`, with the least role (book lesson 20.14), because an event is a fact about the company, not one person's action. It reads the event from THAT company's outbox, so a forged message (company A's event id under company B) finds nothing and sends nothing (TE-2).
- **Authority at delivery time.** Before sending to a subscriber, the consumer re-checks that subscriber's membership in D1 at that moment. A member removed since they subscribed gets nothing, and all their subscriptions are dropped (TE-4, practice question 12). The webhook URL is checked again right before each POST (https, no private or local address after a fresh DNS lookup, no redirects followed), because DNS can change after subscribe.
- **Each delivery goes out once.** The subscriber's object records each event id it delivered, so a repeated queue message sends nothing (`test/webhook.test.ts` W-6; EV-8 end to end).
- **Names carry the step number** (Worker `learn-mcp-step-15`, queues `learn-mcp-step-15-events` and `-events-dlq`, `-order-imports` and `-dlq`, Workflow `learn-mcp-step-15-sales-report`), so step 14's messages and runs are never taken.

## Step 19: the dashboard is one company's data, drawn by a page that holds none

- **The tools take no company.** `show_sales_dashboard`, `compare_periods` and `get_sales_forecast` read through `forTenant()`, so the company comes only from the verified token and row-level security applies to every query. Their inputs are strict: a period, dates, sections or a month count, and an `orgId` argument is refused (`test/dashboard.test.ts` DB-1).
- **Each section reads its own store, each scoped to the caller.** Sales sections and the imports table read Neon as the caller's company; the imports table also filters to the caller's own user id (`QUERIES.recentImports`, `$1` org and `$2` user). The draft section reads the caller's own `UserState` Durable Object, named `org:<orgId>:user:<userId>` from the token.
- **The widget page is the same bytes for every company.** `ui://stockroom/dashboard.html` holds no data; the numbers arrive only in the tool result (`test/dashboard.test.ts` DB-7, `test/tenancy/surfaces.test.ts`).
- **Proof both ways.** The same question in the two test companies gives each its own hand-worked numbers (Lahore's fixture is Karachi's times two) and never the other's names (DB-2, DB-3, DB-5, DB-6), and the cross-tenant suite calls all three tools in both directions (`test/tenancy/tools.test.ts` T1).
