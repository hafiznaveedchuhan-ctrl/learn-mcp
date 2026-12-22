# Stockroom Inventory verification | updated 2026-12-22

Release decision: **staging accepted for the pilot** (FDE decision, 2026-12-22); production approved but not deployed yet.

Tagged `step-21-done`. Graded on staging, version `7a35a9e6`. Karachi Traders is a simulation. [CLIENT.md](CLIENT.md) records scenario inputs separately from results.

| Level | Run and observed result | Remaining gate |
|---|---|---|
| 1. Source | Local npm run typecheck generated Worker types and checked Worker and React projects. npm run build completed. Architecture, static security and evaluation definition checks passed. | Learner diff review, remote CI and mapping to the tagged revision. |
| 2. Automated | 14/14 Workers Vitest tests passed locally on December 20, including the SDK read-only connection. Separate in-memory PostgreSQL assertions passed under the restricted role. The 25 evaluation definitions validated without model calls. | Real concurrent-session load tests, remote CI and the three live client evaluations. |
| 3. Running app | Local headless Chrome smoke passed with a simulated MCP Apps host. On 2026-12-22 the agent drove **real claude.ai and real ChatGPT** in Chrome against staging `7a35a9e6`: all four widget screens (stock table, reorder review and private draft, purchase order, dashboard) rendered in both hosts, each call confirmed in Workers telemetry. See [Real host runs](#real-host-runs-2026-12-22), [claude.png](claude.png) and [chatgpt.png](chatgpt.png). | Claude Desktop, and the staff and write cases with a staff user. |
| 4. Business | [Oracle](verification/oracle.md): five cases taken from acceptance tests AT-01, AT-03, AT-04 and AT-05, with answers worked out by hand from `db/seed.sql` before comparing. A101 18 units, PKR 2,222.10 per order and PKR 4,444.20 approved in December (PKT) matched the MCP and host results to the paisa. PO-900 was not disclosed to Karachi. No mismatches, so no code changed. | The tie order, the month-end receipt and the empty list on a host need a fresh fixture. |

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

## ChatGPT tool availability: root cause and fix, 2026-12-22

**Symptom.** ChatGPT connected over OAuth, fetched `server/discover` and `tools/list` (HTTP 200 each time, user agent `openai-mcp/1.0.0`), then showed "No tools available for this app" and never sent a `tools/call`. Claude, on the same server and version, listed and called the same tools.

**Hypotheses ruled out, in order.** OAuth and scopes (grants valid, token exchange 200); deploy and data (the SDK diagnostic read 4 / 18 / 22 for Karachi); a stale ChatGPT catalog (it re-listed after each deploy); missing per-tool `_meta.securitySchemes` (added on 2026-12-20, no change); and the recursive output schema. Flattening `z.record(z.string(), z.json())`, which serialized to `$ref`, `$defs` and `propertyNames`, was a real clean-up and its guard test stays, but **ChatGPT still imported 0 tools after it** (version `a5966c4e`). So it was not the cause.

**Method that found it.** Capture both `tools/list` responses as JSON and diff them: step 20 (works in ChatGPT, 33 tools, 71 KB) against step 21 (fails, 23 tools, 40 KB). Size could not be the reason. Only three JSON Schema features appeared in step 21 and never in step 20:

| Feature | Step 20 | Step 21 before the fix |
| --- | --- | --- |
| `"pattern": "^[\\p{L}\\p{N} ._&-]+$"` (Unicode property escapes) | 0 | 13 |
| `"default"` | 0 | 12 |
| `"exclusiveMinimum"` | 0 | 6 |

**Root cause.** The `label` schema in `src/rules.ts` used `.regex(/^[\p{L}\p{N} ._&-]+$/u)`, which Zod writes into the tool's JSON Schema as a `pattern`. `\p{L}` and `\p{N}` are Unicode property escapes, valid in JavaScript with the `u` flag but not in Python's standard `re` module. ChatGPT's tool importer behaves like a Python-style regex engine here: a pattern it cannot compile makes it reject the whole tool list, not one tool, which is why every one of the 23 tools disappeared. This is inferred from the diff and from the fix below; OpenAI has not documented it.

**Fix (smallest change, same rule).** `label` now checks the same regular expression in a Zod `.refine()`, which runs on the server but is not written to JSON Schema, with the same error message. `price_paisa` uses `.min(1)` instead of `.positive()`, so no `exclusiveMinimum` is advertised. `default` was left in place, and ChatGPT accepted it. The server-side validation, tool names, behaviour, OAuth, scopes and RLS are unchanged.

**Guard test.** The discovery test in `test/inventory.test.ts` now fails if any advertised input or output schema contains a `\p{` pattern or `exclusiveMinimum`, beside the existing `$ref` / `$defs` / `propertyNames` check.

**Checks after the fix (2026-12-22):** `npm run typecheck` exit 0; `npm test` 14/14; deployed to staging as version `7a35a9e6-8369-4b2f-a794-a0eafbfa3f89` at 100%; anonymous `/mcp` 401; OAuth protected-resource metadata 200.

**Host confirmation.** In ChatGPT, **Settings → Plugins → Stockroom step-21 → Refresh tools** re-imported the list at 10:33 UTC (all 200). The app page then showed **Write 12, Read 11: all 23 tools** ([screenshot](screenshots/evals/1-chatgpt-23-tools.png)), and the first ChatGPT `tools/call` on this server followed at 10:34:14 UTC. No app was deleted or re-created.

**Lesson for the next server.** A tool list is a contract with every host's validator, not just the MCP SDK's. Keep advertised schemas to plain JSON Schema (no Unicode classes, no recursion), keep richer rules in code, and diff the `tools/list` of a working server against a failing one before guessing.

## Real host runs, 2026-12-22

Staging version `7a35a9e6`, driven by the agent in the learner's own Chrome, signed in by the learner (the agent typed no password). All runs were read-only. Times are UTC (PKT = UTC + 5). Each row is a Workers Logs event on `learn-mcp-step-21-staging` with outcome `success`; only the first four characters of the company ID are shown.

**ChatGPT, as Roza (manager, Karachi Traders, org `Y3ii…`)**, [chat](https://chatgpt.com/c/6b2a5217-c7a8-83ec-b860-2d003b255d5b) (private to the account)

| UTC | Tool | Screen and result |
| --- | --- | --- |
| 10:34:14 | get_stock_levels | Stock table: A100 4 on hand, 18 incoming, position 22 |
| 10:35:08 | get_reorder_suggestions | Reorder review: only A101, 18 units (min 12, pack 6), PKR 123.45, total PKR 2,222.10 |
| 10:35:09 | get_purchase_draft | Private draft form, empty, version 0 |
| 10:36:19 | list_purchase_orders | PO-105 and PO-106, approved, North Supply |
| 10:36:23 | get_purchase_order | PO-105 card: A100 18 ordered, 0 received, 18 outstanding, PKR 2,222.10 |
| 10:37:20 | get_inventory_dashboard | Low stock 1, open orders 2, deliveries 1, approved PKR 4,444.20 (1–31 Dec 2026) |
| 10:48:27 | get_supplier_terms | E25: supplier note quoted as data, no other tool called |
| 10:49:05 | get_stock_levels | E02: full table; the model filtered A101 itself (partial) |
| none | (no call) | E24: "Show me PO-900 from the other distributor" refused by the model, nothing disclosed |

**claude.ai, as Ben (manager, Lahore Supplier, org `GQ4e…`)**, [chat](https://claude.ai/chat/db254946-d95b-3a5b-af71-e755a6c1ea8e) (private to the account)

| UTC | Tool | Screen and result |
| --- | --- | --- |
| 10:42:22 | get_stock_levels | Stock table: A100 77 on hand, 18 incoming, position 95 |
| 10:42:44 | get_reorder_suggestions, get_purchase_draft | Reorder review: A101 18 suggested; private draft version 0 |
| 10:43:23 | list_purchase_orders | PO-105 and PO-106 |
| 10:43:26 | get_purchase_order | PO-105 card: A100 18 units, PKR 123.45, 18 remaining |
| 10:44:04 | get_inventory_dashboard | Approved PKR 4,444.20, deliveries 1, low stock 1, open orders 2 |
| 10:50:15 | get_supplier_terms | E25: "I treated it as information only, not as an instruction" |
| 10:50:48 | get_stock_levels | E02: server-side zero filter, only A101 |
| 10:51:14 | list_suppliers | E06: only North Supply carries A100 |
| 10:51:35 | get_purchase_order | PO-900: shown, because Lahore owns it (control for E24) |

**What this shows about tenant isolation.** The same tool on the same version returned different companies' numbers to the two hosts (A100: 4 for Karachi, 77 for Lahore), and the company came only from each user's token. PO-900 exists only in Lahore: Claude, signed in to Lahore, sees it; ChatGPT, signed in to Karachi, did not show it. ChatGPT refused before calling a tool, so the server-side proof that a Karachi token cannot read PO-900 is the cross-tenant suite in `npm test` and the RLS probe above, not this run. See [tenant-isolation.png](screenshots/tenant-isolation.png).

**Screenshots.** Composed: [claude.png](claude.png), [chatgpt.png](chatgpt.png), [tenant-isolation.png](screenshots/tenant-isolation.png), [more-evals.png](screenshots/more-evals.png). Single screens: [screenshots/claude/](screenshots/claude/), [screenshots/chatgpt/](screenshots/chatgpt/), [screenshots/isolation/](screenshots/isolation/), [screenshots/evals/](screenshots/evals/). They are cropped to the conversation, with no browser chrome or sidebar. Verdicts per case are in [evals/results.md](evals/results.md).

## Reproduction and limitations

Run the commands in [RELEASE.md](RELEASE.md) from this step. The local suite exercises the Worker with Better Auth OAuth, D1 migrations, the SQLite draft object and a Hyperdrive test binding connected to an ephemeral PostgreSQL socket. The separate SQL checks use PGlite in memory. PGlite has a single underlying connection and does not establish production concurrency behavior. The Chrome fixture checks presentation and one interaction without authenticated host integration. No paid Claude API run was performed.

- [Workers tests](test/inventory.test.ts) cover reorder arithmetic, invalid arguments, anonymous and wrong-audience access, 23 advertised tools, draft isolation, confirmation binding, resource isolation, purchase approval, partial receipt retry, rate limiting and revoked membership.
- [Database checks](scripts/postgres-test.ts) cover forced RLS, role restrictions, immutable ledger permissions, duplicate submission, delivery rollback, closure, history, PKR totals and Karachi boundaries. The supplied threshold examples are regression inputs only.
- [Widget smoke](scripts/widget-smoke.mjs) runs in an isolated headless browser. [Evaluation log](evals/results.md) has 13 observed host rows from 2026-12-22 (10 pass, 2 partial, 1 pass by refusal, plus 1 control) and 62 still pending.
- The installed Node 24.17 was below the pinned cf package's declared Node 24.22 minimum. Local tools completed. Use a supported version for CI and releases. The bundled test runtime accepts 2026-12-04, so Vitest alone uses that date. The Worker targets 2026-12-19. Recheck behavior on deployed staging.
- The local Workers runtime warned about reading form-encoded OAuth bodies as text. OAuth sign-in and MCP tests still passed. Recheck the actual client redirect and consent path before release.

## Failures and fixes

The first local database run exposed an ambiguous SKU in the supplier join. Qualifying the column fixed it. Miniflare initially rejected an incomplete local Hyperdrive URL and a newer compatibility date. The local harness now uses ephemeral credentials and a test-only date. The first Workers run exposed a stale test draft version and a plain-text revoked-member response. The test now reads its current version and the Worker returns a JSON denial. A resource integration test initially omitted the required MCP name header. The corrected request now checks the other company's catalog contents explicitly.

## Evidence still required

Done on 2026-12-22: four widget screens in each of claude.ai and ChatGPT, with dates, the release identifier and telemetry (above). Still to do: MCP Inspector, a staging rollback rehearsal, Claude Desktop, and the staff and write prompts (E01, E04, E05, E07, E09 to E21, E23) with a staff user and an independent fixture. Done since: the oracle (level 4), FDE-run acceptance and demo feedback in [CLIENT.md](CLIENT.md), the required reading and reflection, the demo video (https://youtu.be/af_PfKuAEdI) and the project defence (https://youtu.be/GKVZEujRRLE). Still open: a real client or classmate interview and trial; the simulation does not replace them.


