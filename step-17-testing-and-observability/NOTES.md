https://learn-mcp-step-17.hafiznaveedchuhan.workers.dev/mcp

# Step 17 notes: Testing, Evals and Observability

Live server: https://learn-mcp-step-17.hafiznaveedchuhan.workers.dev/mcp (deployed 2026-12-17, version `ead9e712-86dd-420e-9dd8-cd716ad4ad5e`)
Route: On my own
Hours: in class 0 · at home 2 · total 2
Defence video: not needed (step 17 is not a milestone; the next one is step 18)

## What I built and how to run it

Stockroom ships changes every week, so step 17 adds the safety net that catches a broken change before a customer does: tests that run the real Worker, evals that check the model still picks the right tool, logs and traces to see what happened in production, and an architecture check that blocks a change crossing a boundary. No new tool was added; the server is the step 16 server plus this net.

| Part | What I added | Main files | Proof |
| --- | --- | --- | --- |
| Tests | A registry guard over `tools/list` and a unit test of the log line, on top of the 425 tests from earlier steps | `test/registry.test.ts`, `test/logging.test.ts` | 433 of 433 pass in CI |
| Evals | 30 prompts with the expected tool, arguments and widget; `npm run evals` (choice-only through the Claude API, then the MCP connector for read-only prompts); a manual pass in both clients | `evals/cases.json`, `scripts/evals.ts`, `evals/README.md`, `evals/results-*.md` | manual pass below |
| Observability | `error_type` and `trace_id` in every tool-call log line; Workers Logs and traces on; custom spans around each tenant transaction, queue send, consumed message and Workflow start; the request's trace id carried into background work | `src/tracing.ts`, `src/audit.ts`, `cloudflare.config.ts`, `OBSERVABILITY.md` | live logs and a trace below |
| Architecture | Six boundaries (R1 to R6) and a script that enforces them | `ARCHITECTURE.md`, `scripts/check-architecture.sh` | deliberate violation below |
| CI | One workflow: architecture check, typecheck, the full suite | `.github/workflows/step-17-tests.yml` | run 50128436699, green |

**How to run it** (from this folder):

```bash
npm test                     # the full suite in the Workers runtime (needs .env.test)
npm run check:architecture   # R1 to R6
npm run typecheck
npm run evals                # needs ANTHROPIC_API_KEY in .dev.vars and EVAL_ACCESS_TOKEN in .env.evals
npm run deploy
```

## My decisions

- **The trace id rides next to the tenant envelope, never inside it.** The envelope (`orgId`, `userId`, `requestId`) is the authority a consumer re-checks, and a step 7 test pins it to exactly those three fields. A trace id is diagnostics, so it is a separate optional `traceId` field in queue messages and Workflow params. Optional, so a message queued before this deploy still parses.
- **`error_type` never holds an error message.** Messages can quote SQL or customer data, so it is `null`, `tool_error`, a Postgres code like `pg_40001`, or a class name like `TypeError`. I changed AU-4's expected log fields in the same change, because the step asks for the error type.
- **CI never runs twice at once.** Each run wipes the same test database (`step-17-ci`), so the workflow has a `concurrency` group. CI needs one secret; the connector password is made fresh per run.
- **Architecture rules:** I accepted all six rules Claude proposed (R1 to R6); each one already held for the code, so the check started green. Rules that tests cover better (no tenant id input, scopes, cross-company access) stay in tests.
- **Zero-cost evals:** no Claude API credits, so `npm run evals` is written but not run. The eval token would come from the MCP Inspector's Quick OAuth Flow, so I didn't write a token script.
- **No separate `test:unit` script:** every Vitest run goes through the same global setup (it migrates the test database), so a "unit only" script would not be faster.
- **`compatibilityDate` stays 2026-12-04**, the newest date the test runtime accepts.

## Resources (none shared with earlier steps)

- Worker `learn-mcp-step-17`; Workflow `learn-mcp-step-17-sales-report`
- D1 `learn-mcp-step-17-auth` (`f5827511-9cf5-4504-8286-aa90cd8f0306`), migrations 0001 to 0003 applied locally and remotely; KV `learn-mcp-step-17-settings` (`666e21b6874a4b0ea23b0f72f0bffbf5`)
- Queues `learn-mcp-step-17-order-imports`, `-order-imports-dlq`, `-events`, `-events-dlq`
- Neon branch `step-17` (`br-wild-resonance-bdl1nivb`, from step-16), migrations 0001 to 0018 on `neondb` and `stockroom_enterprise`; CI branch `step-17-ci` with `stockroom_test` and `stockroom_test_enterprise`
- Hyperdrive `learn-mcp-step-17-shared` (`0a331fc670c34520a3df708d2afd8e67`), `learn-mcp-step-17-enterprise` (`e731259452cf4b66b8a276dffadd5c23`), caching off
- Live companies (D1, checked 2026-12-17): **Rosa's company** (Rosa, admin), shared tier (`neondb`), policies `karachi-traders`; **ben's company** (ben, admin), moved to the **enterprise** tier (`stockroom_enterprise`) before any data. Both seeded with the demo data (100 orders, 11 products, 9 customers) and embedded with bge-m3 (3 documents, 15 and 14 passages, 11 products).
- `compatibilityDate` stays `2026-12-04`, the newest date the test runtime (`@cloudflare/vitest-plugin` 1.10.0) supports (comment in `cloudflare.config.ts`)

## Test plan

What the server needs tested, and which file tests it today. All files are in `test/` and run in the Workers runtime (`@cloudflare/vitest-plugin`) against a Neon test branch.

| Part | What must hold | Tested by today | Gap to close in step 17 |
| --- | --- | --- | --- |
| 28 tools: behaviour | Each tool returns the right data, refuses bad input with a clear error | `sales`, `list-orders`, `create-order`, `draft-tools`, `company`, `search`, `add-policy`, `import-tool`, `report-tools`, `events`, `data-matrix` | none found: every tool is named in at least one behaviour test and in `tenancy/tools` |
| 28 tools: registry | Every tool has a scope, correct annotations (`readOnlyHint`, `destructiveHint`), a strict input schema, and no `orgId`/`userId` input | scopes only (`scopes.test.ts`); strict schemas for some (`validation.test.ts`) | `test/registry.test.ts`: one test over `tools/list` for all four rules |
| Auth and scopes | No token: 401; missing scope: 403 `insufficient_scope`; role re-checked in D1 on every call | `auth`, `tokens`, `scopes`, `roles`, `security` | none |
| Confirmations | Sealed `requestState` bound to company, user, tool and args; expiry; two-call fallback | `confirm` | none |
| Tenancy | No read or write crosses a company, on any surface, in the foreground or background | `tenancy/*` (9 files), `leaks`, `tenant-context`, `router` | none (stays green on every change) |
| Widgets (4) | Each `ui://` page builds, is linked from its tool, and gets a small payload | `widgets-build`, `widgets-descriptions`, `widgets-orders`, `widgets-sales`, `widgets-order-form`, `widgets-payload` | none |
| Skills and resources | Shared and per-company skills served only to that company, cached private | `skills-shared`, `skills-playbook`, `skills-boundary`, `tenancy/surfaces` | none |
| UserState Durable Object | Draft and rate-limit state per `org:<org>:user:<user>` | `user-state`, `draft-tools`, `limits` | none |
| 2 queue consumers | Imports and events are idempotent, re-check authority, dead-letter after retries | `import-consumer`, `events`, `tenancy/import-authority`, `tenancy/events` | trace context in the message (Phase 5) |
| Workflow and tasks | Report steps, wait for approval, status, cancel, authority mid-run | `report-workflow`, `report-tasks`, `task-state`, `tenancy/report-authority`, `tenancy/task-isolation` | trace context in the Workflow params (Phase 5) |
| Security | Injection kept inside «», secrets never in logs or answers, audit row per write | `injection`, `secrets`, `audit` | `test/logging.test.ts`: the log line's fields, including the new `error_type`, and nothing secret or personal |
| Search by meaning | Cites or abstains; retrieval question set | `search`, `pgvector`, `retrieval-eval`, `embed` | none |
| Model behaviour | The model picks the right tool, arguments and widget | nothing (tests can't see this) | `evals/`: 30 cases, `npm run evals`, manual pass in both clients |
| Architecture | Only the tenant module opens a transaction; tools never import the driver | nothing | `ARCHITECTURE.md` + `scripts/check-architecture.sh` in CI |

**What each layer catches that the others don't.**

- **Unit tests** (no database: registry, logging, request-state sealing) catch a broken rule in seconds, on every save.
- **Integration tests over MCP** (most files above) catch what only shows when the real Worker, D1, Neon, the Durable Object, queues and the Workflow run together, such as a missing `set_config` or a consumer that skips the authority check.
- **Evals** catch a reworded description that makes the model choose another tool. All tests still pass when that happens.
- **The architecture check** catches a change that crosses a boundary even when every test passes, for example a tool that opens its own database connection.
- **Logs and traces** catch what nobody predicted, after it happens in production.

## Evals

The automated run needs Claude API credits, which this fork doesn't have. I followed the zero-cost route (step checklist and The Quratulain Zero-Cost AI Workflow): `npm run evals` is written (`scripts/evals.ts`, two parts) and stops with a clear message without a key, spending nothing. The manual pass in Claude and ChatGPT is recorded in `evals/results-claude.md` and `evals/results-chatgpt.md`, with a screenshot for every prompt.

The eval token comes from the MCP Inspector's Quick OAuth Flow (`evals/README.md`), so I didn't write a separate token script.

### Manual pass (first pass, 2026-12-17 and 18)

On my teacher's instruction the manual pass covers the core read journeys a Stockroom user starts with (orders, filters, the sales chart and a business question): 4 prompts in Claude and 5 in ChatGPT, 9 runs, each with screenshots (`claude1.png` to `claude9.png`, `gpt1.png` to `gpt11.png`). The other prompts stay open in the results files for the next pass.

| Client (user) | Prompts run | Right tool | Right arguments | Right widget |
| --- | --- | --- | --- | --- |
| Claude (ben, enterprise tier) | 1, 2, 3, 4 | 4 of 4 | 4 of 4 | 4 of 4 |
| ChatGPT (Rosa, shared tier) | 1, 2, 3, 4, 10 | 5 of 5 | 4 of 5 | 4 of 4 (prompt 10 expects none) |

**What I learned from it.**

- **The tool choice was right every time, in both clients.** The descriptions are doing their job for orders, the sales summary and business questions.
- **One argument failure, caused by the test, not the server:** ChatGPT's prompt 3 ("Which orders included Basmati Rice 5kg?") was asked in the same chat as prompt 2, so ChatGPT kept the `Ayesha General Store` filter and found 2 orders instead of 21. Claude, also in one chat, did not carry the filter over. So an eval prompt must start a **new chat**, or the earlier answer becomes part of the test. No description change: the tool did what it was asked.
- **Claude's prompt 4 recovered by itself:** the first `get_sales_summary` attempt showed "Failed", Claude retried, and the second call drew the chart. The server's error was clear enough for the model to fix its own call.
- **Both tiers work in real clients:** Claude used the enterprise company (dedicated database) and ChatGPT the shared one, with the same widgets.

## Test results and CI

- **CI:** [run 50128436699](https://github.com/hafiznaveedchuhan-ctrl/learn-mcp/actions/runs/50128436699) on commit `a85cb82`: `check:architecture` (R1 to R6 hold), `typecheck`, then `npm test`: **63 test files, 433 tests, all passed** in 333 s. The workflow is `.github/workflows/step-17-tests.yml`; it uses one secret (`STEP17_TEST_DATABASE_URL`, Neon branch `step-17-ci`) and never runs two at once, because each run wipes the same test database.
- **Locally, before step 17's changes (baseline):** 423 of 425 passed in 40 minutes; the 2 failures were `create-order` tests that timed out after a Neon "socket has been closed" error, and both passed on a rerun (8 of 8). From home every test opens a connection to Neon in another region, so a dropped socket is a known flake; CI, close to Neon, took under 6 minutes.
- **New in step 17:** `test/registry.test.ts` (5 tests: tool list matches the scope table, annotations match the scope, no company or user id input, descriptions, widget links) and `test/logging.test.ts` (3 tests: log line fields, `error_type`, no secret in a thrown error's line). `test/audit.test.ts` AU-4 now expects `error_type` and `trace_id`.

## Observability: what the live server recorded

Queried with `npx cf o11y telemetry query` (last 14 hours, 2026-12-18). Every tool call from the manual pass has its log line and a trace id:

| Time (UTC) | Client, tier | Tool | Outcome | error_type | ms | trace_id |
| --- | --- | --- | --- | --- | --- | --- |
| 18:54:14 | Claude, enterprise | list_orders | ok | null | 327 | c4aec2dc… |
| 18:55:31 | Claude, enterprise | list_orders | ok | null | 216 | c70f15d8… |
| 18:56:01 | Claude, enterprise | list_orders | ok | null | 247 | 00dbea90… |
| 18:56:57 | Claude, enterprise | list_orders | ok | null | 352 | e4bb08b9… |
| 18:58:19 | Claude, enterprise | get_sales_summary | ok | null | 107 | c38fb930… |
| 19:08:44 | ChatGPT, shared | list_orders | ok | null | 2062 | 5ba315ee… |
| 19:09:04 | ChatGPT, shared | list_orders | ok | null | 1272 | 70f5dc89… |
| 19:09:28 | ChatGPT, shared | list_orders | ok | null | 1133 | ef4a9ec9… |
| 19:09:51 | ChatGPT, shared | get_sales_summary | ok | null | 1182 | a35b728c… |
| 19:10:22 | ChatGPT, shared | answer_business_question | ok | null | 1103 | c8cd2015… |
| 19:10:24 | ChatGPT, shared | answer_business_question | ok | null | 1209 | 5761438c… |

**A trace of one tool call:** Claude's `get_sales_summary`, trace `c38fb9300d89d96ace6c227683af78e7`: root span `POST /mcp`, **6 spans, 1045 ms, 0 errors**. Its logs show `pg client error (HYPERDRIVE_ENTERPRISE): This socket has been closed`: a dropped database connection that the server handled, so the tool still answered `ok`. The same flake shows up in the local tests.

**What the logs taught me.**

- **Where each log line comes from:** Claude's first `get_sales_summary` attempt ("Failed" in Claude) has no tool-call line, only the successful retry does. That tells me the attempt was refused by the SDK's input check before the handler ran, because `audited()` wraps the handler. So the log line proves a call **reached** the tool; the Worker's request log shows every call that **arrived**. Reading both together is how I tell a bad argument from a failing tool.
- The shared tier answered in about 1.1 to 2 s, the enterprise tier in 0.1 to 0.35 s. These are a handful of calls, so they show where to look, not a conclusion.

## Tool-set review

The eval set has prompts where two tools could both answer (cases 4, 6, 21, 22 and 24):

| Overlap | Tools | Decision for now |
| --- | --- | --- |
| "How did sales go month by month?" | `get_sales_summary` (chart) or `answer_business_question` | Keep both: the summary draws the chart, the question tool answers anything else. Both clients chose `get_sales_summary` |
| Best customers | `get_sales_summary` by customer or `answer_business_question` | Keep both, same reason |
| Sales reports | `generate_sales_report` (task) and `start_sales_report` (step 13) | Candidate to merge: two tools for one job. Not changed in step 17, because a merge changes the report flow that step 14's tests cover; to decide with the full eval pass |
| "What's new?" | `list_recent_events` | Keep; its description names "what's new" |

No description changed in step 17: in the prompts run, every tool choice was right.

## Client support

- **Claude (claude.ai), as ben (enterprise tier):** the orders table and the sales chart rendered; tools ran from the custom connector.
- **ChatGPT (custom MCP server in Plugins), as Rosa (shared tier):** the same widgets rendered, and `answer_business_question` answered in text.

## Screenshots

- `claude.png`: Claude's `get_sales_summary` with the sales-chart widget (eval prompt 4). `claude1.png` to `claude9.png` show prompts 1 to 4.
- `chatgpt.png`: ChatGPT's `get_sales_summary` with the same widget. `gpt1.png` to `gpt11.png` show prompts 1, 2, 3, 4 and 10.
- `ci.png`: the passing CI run on GitHub Actions (run 50128436699, `test` job green, 6m 8s).
- `trace.png`: the live trace of Claude's `get_sales_summary` call, queried with `npx cf o11y telemetry query`: 6 spans, 1045 ms, 0 errors, and the tool-call log line that carries the same `trace_id`.

## Work-checker

I ran the bootcamp's work-checker (`stepcheck --live`) before committing. Everything it checks for the stack, the files and the tenancy rules passes. It flags four lines, and I checked each one by hand:

| Flag | What I found |
| --- | --- |
| "nodejs_compat is set" | It matched the words in a **comment** that says the flag is *not* set. I reworded the comment; the config sets no flag |
| "A migration grants BYPASSRLS" | `0005_connector_role.sql` creates the connector role with **`NOBYPASSRLS`** and refuses to run if the role could bypass row-level security |
| "A schema has orgId and userId" | `src/outbox.ts` line 36 is the **tenant envelope** of a queue message (step 7 rule), built by the server, never a tool input. `RG-3` in `test/registry.test.ts` proves no tool input has a company or user id |
| "Live server answered 403, not 401" | The checker calls from a script, and Cloudflare's bot protection answers that client with 403 before the Worker runs. From a normal client the server answers **401** with `WWW-Authenticate: Bearer resource_metadata=…`, and Claude and ChatGPT both signed in through it |

## Architecture check

`ARCHITECTURE.md` has six rules (R1 to R6); `scripts/check-architecture.sh` (`npm run check:architecture`) checks them and runs in CI. To prove it works, I added `import pg from "pg";` at the top of `src/orders.ts`, ran the check, and undid the change:

```text
R1 violated: src/orders.ts:1: only src/db.ts may import the database driver (pg); use forTenant() from src/tenant.ts
    import pg from "pg";
check-architecture: 1 violation(s). See ARCHITECTURE.md; change a rule in its own commit, never with the code it governs.
exit=1
```

After the undo: `check-architecture: R1 to R6 hold.`

## Practice

Practice:

## Reflection

- What I learned: tests prove the code works, but only evals and logs show what the model and the live server really do, like ChatGPT keeping an old filter in the same chat.
- What was hard, and how I got past it: GitHub 2FA stopped my push from GitHub Desktop, so I pushed from the terminal, and I learned to read CI and logs from the terminal too.
- What I will learn next on my own: how to log refused inputs and read full traces, so a "Failed" call in Claude never goes missing from my logs again.
