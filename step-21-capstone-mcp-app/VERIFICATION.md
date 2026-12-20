# Stockroom Inventory verification | 2026-12-19

Release decision: PENDING

Uncommitted local working tree. Staging only. No Step 21 tag or verified release commit. Recheck the release revision after human review. Karachi Traders is a simulation. [CLIENT.md](CLIENT.md) records scenario inputs separately from results.

| Level | Run and observed result | Remaining gate |
|---|---|---|
| 1. Source | Local npm run typecheck generated Worker types and checked Worker and React projects. npm run build completed. Architecture, static security and evaluation definition checks passed. | Learner diff review, remote CI and mapping to the tagged revision. |
| 2. Automated | 14/14 Workers Vitest tests passed locally on December 20, including the SDK read-only connection. Separate in-memory PostgreSQL assertions passed under the restricted role. The 25 evaluation definitions validated without model calls. | Real concurrent-session load tests, remote CI and the three live client evaluations. |
| 3. Running app | Local headless Chrome smoke passed with a simulated MCP Apps host. It rendered the four React screens, prefilled 18 units and kept HTML-like notes inert. | Staging browser results below. Claude and ChatGPT evidence remains outstanding. |
| 4. Business | Pending. No independent answers or comparisons recorded. | The learner selects cases from the acceptance tests and completes [the oracle](verification/oracle.md). Compare MCP and browser output. Review mismatches with the learner before modifying code. |

## Staging infrastructure verification

- Cloudflare D1 database `learn-mcp-step-21-staging-auth` was created separately. All three migrations succeeded locally and remotely. Before the smoke tests a remote read returned three migration records, zero memberships and zero tenants.
- Neon project `learn-mcp-step-21-staging`, branch `step-21-staging`, database `inventory` and the restricted login `inventory_staging` were created. The migration ran as a transaction. PostgreSQL reported forced RLS on all 11 business tables.
- A real Neon transaction switched to the restricted role for a temporary probe. The role could insert products and could not update the ledger. Four physical units plus six approved incoming units yielded position ten. Switching to a different organization hid the first company's balances and order. Updating its order affected no rows and an insert with the wrong organization was refused. The probe rolled back its fixtures. A subsequent check confirmed no product rows remained. Temporary role-switch privileges were removed and membership rechecked. This did not test a direct password login or Hyperdrive.
- The first dry run used a placeholder Hyperdrive ID. Before publication the CLI verified the real staging Hyperdrive target, restricted inventory_staging role and disabled query caching. No earlier resources or production were used as targets.
- Local recheck passed typecheck, architecture and static checks, all 25 evaluation definitions, local SQL tests, simulated Chrome and 11 of 11 Workers tests. The live smoke run below used separately generated fictional test identities.

## Published staging checks

[Staging /mcp](https://learn-mcp-step-21-staging.hafiznaveedchuhan.workers.dev/mcp) ran Worker version `af237d9a-8b81-40d0-9842-766a8a441cd1` for the following smoke checks. See [the subsequent metadata deployment](#chatgpt-catalog-update). The initial version `e871f51f-4b92-455c-9189-13f012205c02` rounded displayed prices because the locale default omitted paisa. The corrected version forces two decimals and displays PKR. A local browser regression checks both purchase totals and dashboard values.

- The anonymous POST returned 401 with the resource metadata challenge. The resource and authorization metadata endpoints and sign-in page returned 200. The test client now handles both OAuth redirect and JSON navigation responses.
- [Staging harness](scripts/staging-smoke.mjs) created synthetic test organizations, authenticated using OAuth with PKCE, discovered 23 tools and used the staging D1, Durable Object and Hyperdrive bindings. Another company's stock query returned empty. Staff could not approve. The second organization could neither read nor approve the order. Another user in the same company saw an empty private draft.
- A100 started at four units. The original 20-unit shortfall rounded to 24 in packs of six. The synthetic buyer chose 18 units at PKR 123.45. Approval required a confirmation for PKR 2,222.10. Outstanding approved stock removed the shortage. A 10-unit delivery replay left 14 on hand and eight outstanding. Receiving the last eight gave 22 on hand with no remaining quantity. Approval and receipt calls were automated test actions, not client acceptance.
- The headless Chrome test loaded the published MCP Apps resources into a test iframe host and rendered actual staging responses. Evidence covers the [stock table](verification/browser/staging-stock.png), [private draft](verification/browser/staging-reorder.png), [purchase order](verification/browser/staging-order.png) and [dashboard](verification/browser/staging-dashboard.png). The last two show PKR 2,222.10. These screenshots are not Claude or ChatGPT evaluations. No learner-provided oracle was used.

On the final rerun, clicking through from the dashboard fetched the live reorder suggestions and returned zero shortages after the final delivery. Chrome reported no console or page errors across the four screens.

## Connector and fixture checks on 2026-12-20

The FDE reported both connectors connected. Staging D1 showed one unrevoked, unexpired refresh grant per host, each scoped to its own current shared-tier admin membership with inventory read, write and admin scopes. The app maps admin to manager. The two organization IDs differ. No credentials were retrieved. The grants establish authorization. A successful tool call and widget in each actual client remain to be observed.

| Host | Observed account and personal organization | Fixture state |
|---|---|---|
| Claude | ben in ben's company | Lahore Supplier scenario. Three products and four orders. A100 has 77 on hand and 18 incoming. A101 has zero. A102 has 26 on hand and 12 incoming. |
| ChatGPT | roza in roza's company | FDE confirmed the Karachi Traders alias. Three products and three orders. A100 has 4 on hand and 18 incoming. A101 has zero on hand and zero approved incoming. A102 has 26 on hand and 12 incoming. |

After confirmation, D1 matched the current ChatGPT grant and admin membership to the intended organization. Preflight showed no products, suppliers, orders, settings, movements, receipts, audit entries or idempotency keys for that tenant. A guarded transaction applied only [the base fixture](db/seed.sql) to Karachi. The account and organization names were preserved.

The restricted staging login verified North Supply terms on all three products. Only Green Tea (A101) met the reorder condition. Its 18 units on PO-104 are pending and excluded. PO-105 contributes 18 approved units to Black Tea. PO-106 has 12 remaining after six received. A fresh read-only isolation check found no foreign balances in either context. PO-900 was visible only in Lahore, whose balances and order count matched the prior check. No connected host prompt was scored from these database observations.

The Lahore import used [the seed](db/seed.sql) plus the second-company rows in [database.ts](scripts/database.ts) in one guarded transaction. The restricted inventory_staging login saw PO-900 pending in Lahore. In the other tenant context, the order and foreign balances were invisible and an UPDATE setting notes to themselves matched zero rows. Switching back showed PO-900 still pending. This probe tested database policies separately from OAuth.

### Automated counterparts to E01–E25

The command `node scripts/staging-smoke.mjs --staging --cases` exited successfully against the published staging Worker. It creates fresh synthetic identities, a staff membership, orders and stock movements. Run only on staging. It bypasses model selection by specifying tool names and arguments. The following observations cover related operations with different fixtures and do not score the prompts.

| Cases | Direct staging observations | Limits |
|---|---|---|
| E01–E09, E25 | One A100 shortage suggested 24. Zero-only and yesterday filters returned empty. Supplier minimum 12, pack 6 and instruction-like notes returned as data. Weekly prompt retrieval and supplier filtering succeeded. | One SKU cannot prove ranking across five. Model handling of notes and screen selection remain open. |
| E10–E13 | Set 24, read 24 via a second OAuth authorization for the same clerk, confirmed discard, created a new 18-unit draft and submitted. Manager saw no private draft. | Same sign-in session, no second device. |
| E14–E17, E24 | Pending list included the new order. Staff approval and foreign read and approval were denied. Manager confirmed PKR 2,222.10. A separate order was rejected. | Generated order references. Both actual host accounts are managers, so E16 needs a staff connection. |
| E18–E19 | Two identical 10-unit calls left 14 on hand and eight due. Final eight brought stock to 22. | One order, no simulated month boundary. |
| E20–E23 | Issued five to reach 17 and corrected to 32. Karachi date ranges returned 222210 paisa approved this month and zero last month. | Fresh synthetic history. The four browser captures precede the issue and correction. |

The Chrome rerun rendered all four screens without console or page errors. The dashboard drill-down showed zero shortages. No paid API calls, human oracle answers or acceptance decisions were used.

## Host integration investigation on 2026-12-20

### ChatGPT catalog update

The FDE explicitly selected the plugin and reported that ChatGPT still said the inventory tools were unavailable. Through 08:58 PKT, staging telemetry showed no /mcp request after 08:44. The 08:44 token exchange belonged to the earlier diagnostic window. The unrevoked ChatGPT refresh grant matched the staging resource and roza's membership and included stockroom:read. No fresh host authorization failure was visible.

An authenticated local Worker inspection returned 23 tools and 16 UI associations. The serialized stock descriptor included the strict input schema, read-only annotations and ui://inventory/stock.html, but no per-tool OAuth scheme. The [OpenAI authentication guide](https://developers.openai.com/plugins/build/auth) describes this metadata. All 23 tools now advertise OAuth via _meta.securitySchemes including the base read scope and the same additional scope as the runtime guard. This fixes the omission. Its effect on ChatGPT availability is unconfirmed.

After the change, 14/14 Worker tests passed including serialized OAuth assertions for every tool, preservation of 16 UI associations and SDK reads. TypeScript, static security, architecture, PostgreSQL, evaluation definitions and simulated Chrome checks passed. At 09:01:56 PKT Cloudflare deployed version `03cb5753-0874-486c-8f3b-ce671fa49bba` to 100% of staging traffic. Anonymous MCP discovery returned 401, both OAuth documents returned 200 and S256 was advertised. The authenticated Karachi diagnostic predates this release. Await a ChatGPT catalog refresh and inspect its imported tools before another prompt. Claude remains deferred.

### ChatGPT follow-up

At 08:49 Karachi time the staging D1 refresh grant for ChatGPT was unrevoked, unexpired, scoped to the staging MCP resource and linked to roza's current admin membership. It included stockroom:read. A 125-minute telemetry query returned 374 events. The OpenAI client appeared on discovery and tools/list only. The two matching Karachi tool successes came from the earlier SDK diagnostic. A follow-up through 08:52 Karachi time showed no new OpenAI MCP request. No response body from ChatGPT's tool import is available. Installation, active-chat selection, permissions and metadata import remain unverified.

The current agent session exposes no Step 21 tool. A separate clean Chrome session received HTTP 403 at ChatGPT's browser challenge before sign-in. This occurred on chatgpt.com, outside the staging Worker. No authenticated ChatGPT conversation was accessible for capture. The [ChatGPT run sheet](evals/CHATGPT.md) reproduces the original request and includes every evaluation prompt. ChatGPT has 0/25 scored cases and 0/3 confirmed widget captures. Claude web and Desktop are explicitly deferred. The Lahore diagnostic is stopped.

Regression rerun passed 14/14 local Workers tests, both TypeScript checks, PostgreSQL assertions, architecture and static security checks, all 25 prompt definitions and four simulated widget screens. The existing form-encoded OAuth warning persisted. No confirmed staging defect was reproduced, so the Worker was unchanged. The Karachi SDK diagnostic was not repeated.

The FDE reported that ChatGPT could not access inventory tools or show stock. Cloudflare reported 100% of staging traffic on `af237d9a-8b81-40d0-9842-766a8a441cd1`. The anonymous challenge was 401. Both discovery documents returned 200, with the exact staging /mcp resource, /api/auth issuer, inventory scopes and S256 support. D1 showed matching active manager memberships and unexpired grants for this resource. This does not establish that a particular host access token refreshed successfully.

| Karachi time | Client | Method | HTTP | Cloudflare request ID |
|---|---|---|---|---|
| 07:47:22 | ChatGPT | server/discover | 200 | 7e6e3dc4669307e64fae36d97599e18a |
| 07:47:22 | ChatGPT | tools/list | 200 | f4c65410f3c03b555b9dc3d8a7954e5d |
| 07:50:13 | Claude | server/discover | 200 | 7d44421a7a4ba3ae7a6786a3f3439358 |
| 07:50:15 | Claude | tools/list | 200 | 261e977f3bde9df62fb6039e1bda9794 |
| 07:50:15 | Claude | resources/list | 200 | fad283e6942a91ec5861e943bc05fb2d |

Both hosts used 2026-07-28. The 100-minute staging telemetry query ending around 08:26 Karachi showed no matching host tools/call and no tool outcome for either named tenant. Automated Node traffic was excluded from the host verdict. The logs lack discovery response bodies and the original failed prompt time is unknown. Tool import, selection and workspace permissions remain hypotheses. No evidence yet justifies changing the Worker.

The local MCP SDK defaults to legacy initialization. Pinning 2026-07-28 exercised server/discover with a read-only OAuth grant, listed 23 tools, invoked stock and dashboard on a fresh local company and read the stock UI. Other local assertions verified both annotation sets, structured and text responses, all four resources and denial without read scope. The local test company is separate from the named staging tenants.

The [read-only staging diagnostic](scripts/staging-readonly.mjs) initially received HTTP 400 registering a loopback redirect. Declaring a native public client fixed registration. The two temporary local entry points returned 302 to staging with only stockroom:read and PKCE S256. Named-tenant MCP results and real host rendering require separate evidence.

### Named staging accounts through the MCP SDK

On December 20 the Karachi diagnostic completed OAuth with only `stockroom:read` for the confirmed roza organization. The SDK negotiated 2026-07-28, validated 23 tool definitions and fetched all four UI resources with the MCP Apps MIME type and HTML. Both tool calls returned matching structured and text results. A100 had 4 on hand, 18 incoming and position 22. The dashboard showed one shortage, two open approved orders, one delivery and PKR 4,444.20 approved across the fixture history.

| Karachi time | Account and method | Cloudflare request ID | Worker request ID | Outcome |
|---|---|---|---|---|
| 08:39:00 | roza · get_stock_levels | 7020a8b60c703de0e5da1dbe0be66706 | c8afddea-3e88-4161-93c3-563aced0fab1 | success |
| 08:39:01 | roza · get_inventory_dashboard | b1ee5c5ceb2616a45b8432ab4d1273eb | 3e1bda2e-2071-44a7-8e36-6df22a29119d | success |

The first Lahore attempt timed out awaiting the OAuth callback. Only the Karachi diagnostic consent was recorded at the initial check. This timeout does not establish a Claude connector failure.

On the retry at 08:42:58 Karachi time, D1 recorded consent for roza instead of ben. The token exchange returned HTTP 200 at 08:43:00, but the diagnostic rejected the mismatched organization before sending any MCP request. The diagnostic now explicitly requests a fresh OAuth login on every run. The Worker and tenant policies are unchanged.

The SDK used its own browser authorization. ChatGPT tool selection, Claude execution and actual host widget rendering still need direct observation. No E03 verdict or human acceptance follows from SDK results.

## Reproduction and limitations

Run the commands in [RELEASE.md](RELEASE.md) from this step. The local suite exercises the Worker with Better Auth OAuth, D1 migrations, the SQLite draft object and a Hyperdrive test binding connected to an ephemeral PostgreSQL socket. The separate SQL checks use PGlite in memory. PGlite has a single underlying connection and does not establish production concurrency behavior. The Chrome fixture checks presentation and one interaction without authenticated host integration. No paid Claude API run was performed.

- [Workers tests](test/inventory.test.ts) cover reorder arithmetic, invalid arguments, anonymous and wrong-audience access, 23 advertised tools, draft isolation, confirmation binding, resource isolation, purchase approval, partial receipt retry, rate limiting and revoked membership.
- [Database checks](scripts/postgres-test.ts) cover forced RLS, role restrictions, immutable ledger permissions, duplicate submission, delivery rollback, closure, history, PKR totals and Karachi boundaries. The supplied threshold examples are regression inputs only.
- [Widget smoke](scripts/widget-smoke.mjs) runs in an isolated headless browser. [Evaluation log](evals/results.md) has 75 pending host observations, zero live passes claimed.
- The installed Node 24.17 was below the pinned cf package's declared Node 24.22 minimum. Local tools completed. Use a supported version for CI and releases. The bundled test runtime accepts 2026-12-04, so Vitest alone uses that date. The Worker targets 2026-12-19. Recheck behavior on deployed staging.
- The local Workers runtime warned about reading form-encoded OAuth bodies as text. OAuth sign-in and MCP tests still passed. Recheck the actual client redirect and consent path before release.

## Failures and fixes

The first local database run exposed an ambiguous SKU in the supplier join. Qualifying the column fixed it. Miniflare initially rejected an incomplete local Hyperdrive URL and a newer compatibility date. The local harness now uses ephemeral credentials and a test-only date. The first Workers run exposed a stale test draft version and a plain-text revoked-member response. The test now reads its current version and the Worker returns a JSON denial. A resource integration test initially omitted the required MCP name header. The corrected request now checks the other company's catalog contents explicitly.

## Evidence still required

Run MCP Inspector, a staging rollback rehearsal and all 25 prompts per host. Record actual dates, release identifiers and sanitized screenshots for at least three screens per client family. The FDE must supply independent oracle answers, actual client or classmate interview evidence, trial results and feedback, required reading and reflection, demo and project defence. Simulation alone cannot satisfy these gates.


