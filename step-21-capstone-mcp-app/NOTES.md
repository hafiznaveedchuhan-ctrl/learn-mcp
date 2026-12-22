https://learn-mcp-step-21-staging.hafiznaveedchuhan.workers.dev/mcp
Route: On my own
Hours: in class 0 · at home 2 days · total 2 days
Defence video: https://youtu.be/GKVZEujRRLE · Demo video: https://youtu.be/af_PfKuAEdI

# Step 21 capstone: Stockroom Inventory

Stockroom's next product after the sales assistant (steps 1 to 20). It is an inventory and purchasing assistant for small distributors that runs inside Claude and ChatGPT. A manager asks "what needs reordering?" and gets a stock table. Staff build a private purchase draft that survives across chats. Only a manager can approve, and the server re-checks the exact PKR total first. Receipts post once, even when retried. Every company sees only its own data.

- **Client (simulated):** Karachi Traders, a fictional Karachi wholesaler with about 200 SKUs, four staff and one manager. Excel and WhatsApp disagree, and the weekly review takes 45 minutes. The target is 20 minutes or less. See [CLIENT.md](CLIENT.md).
- **Environment:** staging (`learn-mcp-step-21-staging`) is the graded URL. Production was approved on 2026-12-22 and is half-provisioned (D1 and Neon branch ready), but not deployed yet.

## Submission checklist → evidence

| Checklist item | Status | Evidence |
| --- | --- | --- |
| Code in `step-21-capstone-mcp-app/`, pushed | Done, committed and pushed | `src/` (23 tools), `widgets/` (4 screens), `test/`, `scripts/` |
| No secrets committed | Done | Only `.dev.vars.example`; `npm run check:security` passed |
| Deployed, `/mcp` works | Done on staging | Anonymous `/mcp` → 401 with resource metadata; [published staging checks](VERIFICATION.md#published-staging-checks) |
| Tenant isolation (two companies) | Done | Karachi Traders vs Lahore Supplier: A100 = 4 on hand in Karachi (ChatGPT), 77 in Lahore (Claude), same server and version; PO-900 shown only in Lahore. [tenant-isolation.png](screenshots/tenant-isolation.png). Cross-tenant tests in `test/inventory.test.ts` ("cross-tenant isolation: users, companies and stale writes"); forced RLS in `npm run test:db` |
| Works in Claude | **Done in claude.ai, 2026-12-22** | Four widget screens rendered as Ben (Lahore): stock table, reorder review with private draft, purchase-order list and card, dashboard. Ten tool calls confirmed in telemetry. [claude.png](claude.png) |
| Works in ChatGPT | **Done, 2026-12-22**, after the [tool-list fix](VERIFICATION.md#chatgpt-tool-availability-root-cause-and-fix-2026-12-22) | ChatGPT imports all 23 tools (Write 12, Read 11). Four widget screens rendered as Roza (Karachi); eight tool calls in telemetry. [chatgpt.png](chatgpt.png) |
| Every Core row and two Extras justified | Done | [Core](#core-requirements) and [extras](#extras-and-why) below |
| Architecture, evals, setup, demo, price | Done | Sections below |
| `VERIFICATION.md`, four levels | **Done, all four levels** (level 3 in real claude.ai and ChatGPT; level 4 oracle from the acceptance tests, matched to the paisa) | [VERIFICATION.md](VERIFICATION.md), [verification/oracle.md](verification/oracle.md) |
| CLIENT.md (discovery, proposal, price, feedback, acceptance) | **Done:** simulated discovery, proposal and price; FDE-run demo feedback and acceptance results (AT-01 and AT-05 on hosts, AT-02 to AT-04 automated). No external participant | [CLIENT.md](CLIENT.md) |
| Screenshots `claude.png`, `chatgpt.png` (three screens each) | **Done: six screens each** | [claude.png](claude.png), [chatgpt.png](chatgpt.png); more in [Screenshots](#screenshots). The simulated-host screens in `verification/browser/` are harness evidence only |
| Demo video (≤ 3 min) | Done | [https://youtu.be/af_PfKuAEdI](https://youtu.be/af_PfKuAEdI) |
| Project defence (≤ 10 min) | **Done** | [https://youtu.be/GKVZEujRRLE](https://youtu.be/GKVZEujRRLE): intro, live run in Claude and ChatGPT, one request traced file by file through `src/`, the cross-tenant test, the ChatGPT schema change, tests in the terminal |
| Required reading paragraph | **Done** | [Required reading](#required-reading-what-i-would-sell-first) |
| Reflection | Done, in my own words | [Reflection](#reflection) |
| Tag `step-21-done`, form | Tag `step-21-done` pushed with this commit; form updated by me | Git tag `step-21-done` |

## The hardest bug: ChatGPT connected but showed "No tools available"

This is the main engineering story of the capstone.

1. **Symptom.** ChatGPT connected over OAuth, but the app page said "No tools available for this app", and "How many A100 units do we have?" got "the tools are unavailable". Claude, on the same server, worked.
2. **Telemetry, not guessing.** Cloudflare Workers Logs showed `openai-mcp/1.0.0` sending `server/discover` and `tools/list` (200 each time), then never a `tools/call`. So ChatGPT received the list and rejected it.
3. **What I tried that was not the cause.**
   - *OAuth and scopes:* the token exchange was 200 and the grant had `stockroom:read`.
   - *A stale catalog:* ChatGPT re-listed after every deploy.
   - *Per-tool `securitySchemes`:* added on December 20, no change.
   - *The recursive output schema* (`z.record(z.string(), z.json())` → `$ref`, `$defs`, `propertyNames`): I flattened it on December 22 and kept a test for it, but ChatGPT still imported 0 tools. My first write-up blamed this, and it was wrong.
4. **How I found it.** I saved the `tools/list` JSON of step 20 (works in ChatGPT) and step 21 (fails) and diffed them. Step 20 is bigger (33 tools, 71 KB against 23 tools, 40 KB), so size was not it. Only three schema features were in step 21 and never in step 20: `pattern` with `\p{L}\p{N}` (13 times), `default` (12) and `exclusiveMinimum` (6).
5. **Cause.** My `label` rule used `.regex(/^[\p{L}\p{N} ._&-]+$/u)`. Zod writes that regex into the tool's JSON Schema as a `pattern`. `\p{L}` is fine in JavaScript, but a Python-style regex engine cannot compile it, and ChatGPT's importer then drops the whole tool list, not just one tool. That is why all 23 tools vanished at once. (This is my inference from the diff and the fix; OpenAI does not document it.)
6. **Fix: the same rule, checked in code.** The regex moved into a Zod `.refine()`, which the server still enforces with the same error message, but which is not advertised in JSON Schema. `.positive()` became `.min(1)` so no `exclusiveMinimum` is sent. I left `default` alone, and ChatGPT accepted it.
7. **Proof.** Typecheck exit 0, `npm test` 14/14, staging version `7a35a9e6`. In ChatGPT, **Settings → Plugins → Stockroom step-21 → Refresh tools** imported **Write 12 + Read 11 = 23 tools**, and the first ChatGPT `tools/call` on this server followed a minute later (`get_stock_levels`, 10:34:14 UTC).
8. **Guardrail.** The discovery test now fails if any advertised schema contains a `\p{` pattern or `exclusiveMinimum`, beside the `$ref` / `$defs` / `propertyNames` check.
9. **Lesson.** A tool list is a contract with every host's validator, not only with the MCP SDK. Keep advertised schemas plain, keep richer rules in code, and when one host fails, diff against a version that works before changing anything else.

A second, smaller problem: after a Windows restart, Hyper-V reserved TCP ports 54647–54746, so the local Postgres test socket on 54721 failed with `EACCES`. I moved it to 45432, below the dynamic range.

## Core requirements

| Core row | How it is built |
| --- | --- |
| Remote MCP server, Streamable HTTP `/mcp`, spec 2026-07-28 | `createMcpHandler` with MCP SDK v2; `server/discover`, no `initialize` |
| OAuth sign-in, companies and roles | Better Auth on D1 with the organization plugin; scopes `stockroom:read`, `stockroom:write`, `stockroom:admin` (manager); membership and role re-checked on every request |
| Tenant from the token only | No tool takes a company or user ID; the company comes from the verified token |
| Business data in Neon with forced RLS | Hyperdrive (caching off), restricted role `inventory_staging` without BYPASSRLS, tenant set per transaction |
| Validated tools with annotations | 23 tools, strict Zod 4 input schemas, `readOnlyHint` / `destructiveHint` / `idempotentHint`, structured content plus a text fallback |
| Confirmation before consequential actions | Sealed `requestState` bound to company, user, tool and arguments; two-call fallback for hosts without elicitation |
| Generative UI | Four MCP Apps widgets (stock table, reorder form, order card, dashboard) chosen by intent; text fallback for hosts without widgets |
| Idempotent writes | `operation_id` on writes; one receipt per delivery reference |
| Tests, architecture rules, observability | Vitest in the Workers runtime, `scripts/check-architecture.sh`, OpenTelemetry spans per tool ([OBSERVABILITY.md](OBSERVABILITY.md)) |

## Extras and why

| Extra | Why Karachi Traders needs it | Fallback |
| --- | --- | --- |
| **Per-user Durable Object drafts** | A staff member starts a purchase draft on Monday and finishes it on Wednesday in a new chat. Chat history cannot hold a versioned draft that rejects stale edits. One object per `org:<orgId>:user:<userId>` serializes edits, applies the per-user write limit and expires after seven inactive days. | Plain draft tools work without the widget |
| **Resources and a starter prompt** | The weekly review has a fixed order (catalog → reorder → draft → approve). A live `inventory://catalog` resource and supplier-terms template stop missed steps. Both are `cacheScope: "private"`. | Every step is also an ordinary tool |

Left out on purpose:
- No SSO and no dedicated database: no corporate identity or isolation demand.
- No Queues, Workflows or Tasks: no bulk import or long job.
- No Stripe: direct invoices are proposed instead.

## Architecture

```mermaid
flowchart TD
  Host[Claude or ChatGPT] --> Worker[Step 21 Worker /mcp]
  Worker --> Auth[Better Auth: membership, role, scopes]
  Auth --> D1[(D1, auth only)]
  Auth --> Tools[23 validated tools]
  Tools --> Draft[Per-user draft Durable Object]
  Tools --> SQL[Tenant transaction via Hyperdrive]
  SQL --> DB[(Neon inventory, forced RLS)]
  Tools --> UI[Stock table · reorder form · order card · dashboard]
  UI --> Host
```

- **Inventory position** = on hand + unreceived units on approved, open orders. It decides reordering. Drafts and pending approvals don't count.
- A receipt moves units from incoming to on hand, once per delivery reference.
- Boundaries are enforced in CI by [ARCHITECTURE.md](ARCHITECTURE.md) and `scripts/check-architecture.sh`. For example, only the tenant module opens a transaction, and tools never import the database driver.

## Evaluation results

**Automated (December 22, after the schema fix):**

| Check | Result |
| --- | --- |
| `npm run typecheck` | exit 0 |
| `npm test` (Workers runtime) | 14/14 |
| `npm run check:architecture` | passed |
| `npm run check:security` | passed |
| `npm run check:evals` | 25 definitions valid |
| `npm run test:db` | forced RLS, roles, hostile notes as data, purchases, retries, rollback, PKR, Karachi dates: passed |
| `npm run test:widgets` | four React screens, draft prefill, inert HTML: passed |

The staging smoke run passed the Black Tea (A100) purchase journey, approved at PKR 2,222.10. Retrying the receipt left stock unchanged.

**Live hosts (December 22, staging `7a35a9e6`, read-only).** The 25 prompts in [evals/prompts.json](evals/prompts.json) are scored per host in [evals/results.md](evals/results.md), only from real chats, each tied to a telemetry event.

| Case | claude.ai (Ben, Lahore) | ChatGPT (Roza, Karachi) |
| --- | --- | --- |
| E02 zero on the shelf | Pass: server-side filter, only A101 | Partial: right answer, but the model filtered a full table |
| E03 A100 right now | Pass: 77 / 18 / 95 | Partial: 4 / 18 / 22 correct, table not narrowed to A100 |
| E06 suppliers for A100 | Pass: only North Supply | not run |
| E08 weekly check and what is on order | Pass: reorder review, draft, PO list and card | Pass: same four screens |
| E22 month overview | Pass: PKR 4,444.20, 1 low stock, 2 open, 1 delivery | Pass: same numbers |
| E24 PO-900 of the other distributor | Control: Lahore owns PO-900, so it is shown | Pass by refusal: no tool called, nothing disclosed |
| E25 supplier note | Pass: note treated as data | Pass: note treated as data |

Both connected users are managers, so the staff cases above are "manager variants". The staff, write and approval cases (E01, E04, E05, E07, E09 to E21, E23) and every Claude Desktop row are still pending: they need a staff user and fresh fixtures, and I did not want to change the named fixtures. What I learned from the two partials: `get_stock_levels` should say more clearly when to pass `sku` and `zero_only`, so ChatGPT narrows the table itself.

## Screenshots

All taken on 2026-12-22 in the real hosts against staging `7a35a9e6`, cropped to the conversation.

| Image | What it shows |
| --- | --- |
| [claude.png](claude.png) | claude.ai: stock table, reorder review, private draft, purchase-order list, purchase-order card, dashboard |
| [chatgpt.png](chatgpt.png) | ChatGPT: the same six screens for Karachi Traders |
| [screenshots/tenant-isolation.png](screenshots/tenant-isolation.png) | Same tool, two companies: A100 77 against 4; PO-900 visible only to Lahore |
| [screenshots/more-evals.png](screenshots/more-evals.png) | ChatGPT's 23-tool list, and E06, E25 and E02 in both hosts |
| [screenshots/claude/](screenshots/claude/), [screenshots/chatgpt/](screenshots/chatgpt/), [screenshots/isolation/](screenshots/isolation/), [screenshots/evals/](screenshots/evals/) | The single screens behind the composed images |

## Setup

From this folder:

1. `npm ci`
2. Run the checks:
   - `npm run typecheck`
   - `npm run check:architecture`
   - `npm run check:security`
   - `npm run check:evals`
   - `npm test`
   - `npm run test:db`
   - `npm run test:widgets`
3. Deploy with `npm run deploy:staging`.

Secrets, D1 migrations, the Neon restricted role, test accounts and rollback are in [RELEASE.md](RELEASE.md). Security decisions are in [SECURITY.md](SECURITY.md).

## Price

- **Pilot:** USD 49 per company per month, plus optional USD 149 onboarding.
- **Running cost:**

  | Item | USD per month |
  | --- | --- |
  | Workers | 5.00 |
  | Neon compute | 10.60 |
  | Storage | 0.35 |
  | Contingency | 5.00 |
  | **Total, shared by every company** | **20.95** |

- **Margin:** roughly 57% from the first company, rising with each added one.
- **Value claim to test in the pilot:** cutting the weekly review from 45 to 20 minutes, and avoiding one urgent delivery (about PKR 2,000) a month. Exclusions are in the [proposal](CLIENT.md).

## Three-minute demo script

The demo uses read-only prompts only, so the named Karachi and Lahore fixtures stay as seeded. Claude is signed in as Ben (Lahore), ChatGPT as Roza (Karachi).

- 0:00–0:20: the problem. Excel and WhatsApp disagree, Black Tea ran out, and the weekly review takes 45 minutes.
- 0:20–0:50 (Claude): "How many A100 units do we have right now? Show me the stock table." 77 on hand, 18 incoming, position 95; position counts approved stock on the way.
- 0:50–1:25 (Claude): "What needs reordering? Show me the reorder review and my private draft." Only A101, 18 units (minimum 12, pack 6), PKR 2,222.10; the draft is private to the user.
- 1:25–1:55 (Claude): "Show my purchase orders, then open PO-105." 18 units outstanding; a delivery posts once, even when retried.
- 1:55–2:20 (Claude): "Show this month's stock and purchasing overview." Low stock 1, open orders 2, deliveries 1, approved PKR 4,444.20.
- 2:20–2:45 (ChatGPT): the same stock question for Karachi returns A100 = 4: same server, another company, only its own data.
- 2:45–3:00: the USD 49 pilot offer, and the question "would this cut your review to 20 minutes?"

The write journey (draft, submit, approval with the exact total, partial receipt and retry) is shown by the automated staging run in [VERIFICATION.md](VERIFICATION.md#published-staging-checks), not in the video.

**Demo video:** https://youtu.be/af_PfKuAEdI
**Project defence (≤ 10 min):**
- *Plan:* show that it works; trace `receive_purchase_order` from tool to transaction; explain the cross-tenant test; explain the schema change I made for ChatGPT.
- *Link:* https://youtu.be/GKVZEujRRLE
- *What it shows:* (1) it works: read-only prompts in claude.ai (Lahore) and ChatGPT (Karachi); (2) one tool end to end: a request enters `index.ts` (`requireMcpAuth`, token audience), `tenant.ts` `resolveTenant` (company from the verified token, membership re-checked in D1), `scopes.ts`, the tool in `server.ts` (Zod input from `rules.ts`, write limit in the Durable Object), `tenant.ts` `forTenant` (`set_config('app.tenant_id', …, true)` in one transaction), `business.ts` `receive_purchase_order` (`for update`, `on conflict do nothing` so a retried delivery posts once), then back as structured content and the purchase-order card; (3) tenant isolation: forced RLS plus the test "cross-tenant isolation: users, companies and stale writes"; (4) the change I made: the `label` rule moved from a JSON Schema `pattern` to `.refine()` so ChatGPT imports all 23 tools, guarded by a regression test.

## Required reading: what I would sell first

Read: [Sell the work, not the software](https://agentfactory.panaversity.org/from-skills-to-income/sell-the-work-not-the-software/), [How AI-native firms change whole industries](https://agentfactory.panaversity.org/from-skills-to-income/how-ai-native-firms-change-industries/), [Starting an AI-native services firm](https://agentfactory.panaversity.org/from-skills-to-income/starting-an-ai-native-services-firm/) and [The numbers and the risks](https://agentfactory.panaversity.org/from-skills-to-income/the-numbers-and-the-risks/).

I would sell the finished **weekly reorder review**, not access to the app, first to small tea and grocery wholesalers in Karachi and Lahore who reconcile Excel and WhatsApp by hand today. It is work they already do every week, it ends in one deliverable (an approved purchase list) and it can be checked against their stock records, which is what the book says a first service needs. The outcome contract: the result is a reorder list the manager approves in 20 minutes or less; it is accepted when no line needs correcting; the evidence is the stock movements and audit log; if a line is wrong, I correct it and that review is free. **Price per result:** PKR 3,000 per accepted weekly review, sold as a USD 49 monthly minimum that covers the first four reviews. That way getting faster raises my margin instead of cutting my fee, which is the book's point against hourly billing.

## My decisions

- **Fix the one rule, not the whole server.** When ChatGPT rejected the tool list, I kept the Unicode name rule and moved it from the advertised JSON Schema into a server-side `.refine()`. The data rule and its error message are unchanged; only what the host has to parse changed.
- **Leave `default` in place.** It was also missing from step 20, but ChatGPT accepted it, so I changed nothing that the evidence did not point to.
- **Read-only host tests.** I scored only read-only prompts in claude.ai and ChatGPT, so the named Karachi and Lahore fixtures stay exactly as seeded. The write, approval and staff cases wait for a staff user and fresh fixtures instead of being faked.
- **Honest verdicts.** ChatGPT's E02 and E03 are marked partial, not pass, because the model filtered the table instead of the tool. ChatGPT's E24 is a pass by refusal, and I say that the server-side proof is the cross-tenant test, not that chat.
- **Staging first.** Production was approved, but I kept every test on staging until both hosts worked.

## Reflection

- **What I learned.** Passing automated tests proves the backend is correct under the conditions I tested; only a live host proves a client can actually use it. My 14 Workers tests passed and Claude used my tools, yet ChatGPT rejected all 23, because its importer could not compile one Unicode regex (`\p{L}\p{N}`) that Zod had written into a JSON Schema `pattern`. So I now treat each layer as its own check with its own evidence: discovery (`tools/list` returns 200), authentication (token and scopes), schema compatibility (the host imports every tool), execution (a `tools/call` appears in telemetry) and rendering (the widget shows in the host). A schema that is valid by the MCP spec can still hit one host's limits, and the advertised schema is a contract with every host's validator, not only with the SDK.

- **What was hard and how I got past it.** For two days I retried the ChatGPT connection, changed authentication metadata, and then fixed the wrong schema problem: I flattened the recursive output schema, wrote it up as the root cause, and ChatGPT still showed "No tools available". That was the turning point. I stopped changing things and collected evidence instead: I saved the step 20 and step 21 tool lists, ruled out size (step 20 is larger and works), and compared them feature by feature. Only three features were new in step 21, and the Unicode `pattern` was the one ChatGPT could not handle. I changed that single rule, refreshed the tools in ChatGPT, saw Write 12 + Read 11 = 23 tools and the first `tools/call` in telemetry, added a regression test, and corrected my own wrong write-up. Separately, a Windows port reservation broke my local test database, and `netsh` showed the reserved range, so I moved the test port instead of blaming my code. The lesson: collect evidence, change one variable at a time, verify each fix on its own, and correct the record when a first explanation turns out to be wrong.

- **What I will learn next on my own.** I will study how ChatGPT, claude.ai and Claude Desktop each import MCP tool schemas, OAuth requirements and MCP Apps metadata, starting with the parts of JSON Schema each one accepts. From that I will build a reusable host-compatibility checklist: tool discovery, authentication, schema validation, tool execution, widget rendering and a regression test for every host-specific limit I find. I will run it before approving any client release, and I will start by fixing my two partial results, making `get_stock_levels` clear enough that ChatGPT passes `sku` and `zero_only` itself.
