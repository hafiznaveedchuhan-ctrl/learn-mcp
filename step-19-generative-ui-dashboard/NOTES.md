https://learn-mcp-step-19.hafiznaveedchuhan.workers.dev/mcp

# Step 19 notes: Generative UI, an intent-driven sales dashboard

Live server: https://learn-mcp-step-19.hafiznaveedchuhan.workers.dev/mcp (Worker `learn-mcp-step-19`, release **v1.19.0**, version `7d14ae92-0188-4607-a05c-104a245d7de6` (with the first-pass fixes; first deploy `c7355fc7-786a-4cfe-bfcd-495f52a31eb0`), deployed 2026-12-18)
Route: On my own
Hours: in class 0 · at home about 3.5 · total about 3.5

Check the live release with no sign-in: `curl -s -o /dev/null -D - https://learn-mcp-step-19.hafiznaveedchuhan.workers.dev/mcp | grep -i stockroom-version` → `stockroom-version: 1.19.0`.

## What I built and how to run it

A Stockroom manager asks in plain words ("how did we do last quarter?", "forecast next quarter", "show my imports and my draft order") and the model picks the screen. The server fills that screen with the caller's company's live data, built only from **approved parts**, and the same widgets render in Claude and ChatGPT.

| README instruction | What I built | Proof |
| --- | --- | --- |
| 1. Copy step 18 | `step-19-generative-ui-dashboard/` from step 18: own Worker, D1 `learn-mcp-step-19-auth`, KV, two queues with DLQs, Workflow `learn-mcp-step-19-sales-report`, two Hyperdrive configs (caching off), Neon branches `step-19`, `step-19-dev`, `step-19-ci` | `test/config.test.ts` CF-1 to CF-5 (every name is step 19, no step 18 id, no staging) |
| 2. Design the dashboard | [DASHBOARD.md](DASHBOARD.md): the brief, approved parts vs fixed screens, architecture, 10 intents → tools → skill → widget | DASHBOARD.md |
| 3. Widget library | `widgets/src/lib/`: `KpiCard`, `DataTable`, `BarChart` (estimate bars outlined and labelled), `TextBlock`, `BlockView`, `format.ts`, `theme.css`. One prop shape, host theme colours, every value rendered as React text. The new dashboard widget, the sales chart and the orders table all use it | `npm run typecheck` (widgets too), `test/injection.test.ts`, architecture rule R6 |
| 3. Approved parts | `src/dashboard-schema.ts`: a Zod `discriminatedUnion` of `kpi`, `table`, `chart`, `text` with caps (8 blocks, 25 rows, 6 columns, 24 bars). The server checks every dashboard with it before sending; the widget checks every block again and shows an unknown one as a sentence | `test/dashboard.test.ts` DB-3 |
| 4. Wire intents to UI | Three read-only tools on `ui://stockroom/dashboard.html`: `show_sales_dashboard` (named period or from/to, 1 to 4 sections: kpis, trend, top_products, top_customers, recent_orders, imports, draft), `compare_periods`, `get_sales_forecast` (straight-line trend on the last 6 full months, always labelled estimate). The dashboard's period buttons call the tool again through the host and tell the model the new period (`updateModelContext`) | `test/dashboard.test.ts` DB-1 to DB-9 |
| 4. Skills | New shared skill `sales-dashboard` (question → tool → screen table); `monthly-sales-review` now starts from the dashboard | DB-9, `test/skills-shared.test.ts`, `test/skills-boundary.test.ts` |
| 4. Widgets fed by the right store | Sales sections and imports from **Neon** (through `forTenant`), the draft from the user's **Durable Object**, reports from the **Workflow** (existing report card) | DASHBOARD.md intent table; DB-4 |
| 5. Evaluate | [evals/dashboard-cases.json](evals/dashboard-cases.json): 20 cases covering all 10 intents, paraphrases, one "no widget" case and two tenant cases; manual first pass below | Eval table below |
| 6. Reflect | This file | Below |

Run it: `npm install`, `npm run dev` (local), `npm test` (Workers runtime, against `step-19-ci`), `npm run typecheck`, `bash scripts/check-architecture.sh`, `npm run deploy`, `node scripts/smoke.ts --target production`.

## My decisions

- **workers.dev, one Worker.** Step 18 already proves staging and custom domains; step 19 is about the dashboard, so it runs as one Worker on `learn-mcp-step-19.hafiznaveedchuhan.workers.dev` and leaves step 18's domains untouched.
- **A library plus one composable dashboard, not one widget per question.** The model chooses the tool and the sections; the server builds the blocks. The model never sends layout or HTML, so a prompt injection can at most pick a different approved screen (book lesson 20.10).
- **Totals in the database.** Every card and bar is a SQL total for the caller's company; the widget gets a few KB, never raw orders (lesson 20.8). DB-3 keeps a dashboard under 20 KB.
- **Forecast method.** A least-squares straight line through the last 6 full months, extended 1 to 6 months, never below zero. Simple enough to explain in one sentence, which the screen does, and never shown as a fact: the bars are outlined and say "estimate".
- **Where a fixed UI is better.** Placing an order stays the fixed order form (`open_order_form`): it is frequent, known work with a confirmation, and a stable form is faster and safer than a generated one. Long reports stay on the report card driven by the Workflow. Generative screens are for the managers' varied questions.
- **CI: tests only** (`.github/workflows/step-19-tests.yml`, secret `STEP19_TEST_DATABASE_URL`, branch `step-19-ci`): typecheck, architecture check and the full suite on every push that touches this step.

## Tenant isolation

- The three tools read through `forTenant()`: the company comes only from the verified token, row-level security applies, and the strict input refuses an `orgId` (DB-1).
- Each section reads only the caller's data: Neon as the caller's company, the imports table also filtered to the caller's own user id (`QUERIES.recentImports`), the draft from `org:<orgId>:user:<userId>`.
- The widget page is the same bytes for every company (DB-7, `test/tenancy/surfaces.test.ts`).
- Tests with hand-worked numbers: the same question in two test companies gives each its own totals (Lahore's fixture is Karachi's ×2) and never the other's names (DB-2, DB-3, DB-5, DB-6). The cross-tenant suite calls all three tools in both directions (`test/tenancy/tools.test.ts` T1).
- **Live proof.** Two real companies on production: ben's company (enterprise, `stockroom_enterprise`, Claude) and ROZA's company (shared, `neondb`, ChatGPT), both seeded with the same demo data. I imported 6 orders dated August and September 2026 into ben's company only. Then the same words, "How did we do last quarter?", gave:

| Company | Client | Revenue Jul–Sep 2026 | Orders | Matches Neon |
| --- | --- | --- | --- | --- |
| ben's company (enterprise) | Claude | PKR 601,320.00 | 30 | ✅ |
| ROZA's company (shared) | ChatGPT | PKR 304,170.00 | 24 | ✅ |

The Neon check ran as the owner with `app.tenant_id` set per company and printed counts only: ben 30 orders, 601,320, 6 imported lines; ROZA 24 orders, 304,170, 0 imported lines.

## Evals: first manual pass (production)

Claude: claude.ai, ben's company. ChatGPT: ChatGPT Plugins, ROZA's company. Screenshots `CLAUDE1.PNG` to `CLAUDE4.PNG` and `GPT1.PNG` to `GPT7.PNG`.

| Case | Client | Prompt | Expected | Chosen | Widget | Numbers | Result |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1, 19 | Claude | How did we do last quarter? | `show_sales_dashboard` | `answer_business_question`, then `compare_periods` (Q3 vs Q2) | Comparison | 601,320 / 30 ✅ | Partial: right numbers, wrong screen |
| 4 | Claude | Show me next quarter's sales forecast. | `get_sales_forecast` | `get_sales_forecast` | Forecast chart, 3 outlined "estimate" bars, method text | 458,166.57 estimate | Pass |
| 14 | Claude | Show my pending imports and my draft order. | `show_sales_dashboard` (imports, draft) | `view_draft` and `get_import_status`; said no tool lists imports | none | – | Fail |
| 1, 20 | ChatGPT | How did we do last quarter? | `show_sales_dashboard` | `show_sales_dashboard` | Dashboard: cards, period buttons, trend, top products, top customers | 304,170 / 24 ✅ | Pass, but the 3-bar month chart was drawn far too tall |
| 6 | ChatGPT | Compare November with October. | `compare_periods` | `compare_periods` | Comparison cards and side-by-side table | 92,720 vs 117,080 | Pass |

**Fixes after the first pass** (description changes are what practice question 4 asks for):

- `compare_periods` now says it is not for how ONE period went ("how did we do last quarter?" → `show_sales_dashboard`); `answer_business_question` says the same.
- `show_sales_dashboard` names "list the user's pending or recent imports with or without their draft order"; `get_import_status` and `view_draft` point to it for that.
- `BarChart` keeps its own size (wider slots for few bars) instead of stretching to the host's width.

**Final pass** (version `7d14ae92`, connectors refreshed, each prompt in a NEW chat; screenshots `FINAL-CLAUDE-A.PNG` to `FINAL-CLAUDE-D.PNG`, `FINAL-GPT-A.PNG` to `FINAL-GPT-C.PNG`). My first retry ran in the old chats: Claude answered from what it remembered and ChatGPT wrote "Previously retrieved ... in this conversation", with no tool call, so I did not count it.

| Case | Client | Prompt | Chosen | Widget | Numbers | Result |
| --- | --- | --- | --- | --- | --- | --- |
| 1, 19 | Claude | How did we do last quarter? | `show_sales_dashboard` (with the `sales-dashboard` skill) | Dashboard: cards, period buttons, trend, top products, top customers | 601,320 / 30 ✅ | Pass (was Partial) |
| 14 | Claude | Show my pending imports and my draft order. | `show_sales_dashboard` (imports, draft) | "My recent imports": 1 import, finished, 6 / 6 / 0; "you have no draft order right now" | ✅ | Pass (was Fail) |
| 1, 20 | ChatGPT | How did we do last quarter? | `show_sales_dashboard` | Dashboard, month chart now its normal size | 304,170 / 24 ✅ | Pass (chart fixed) |

The same words still show each company its own data: ben's top product is Basmati Rice 5kg (201,650, including the 6 imported orders), ROZA's is Cooking Oil 5L (98,000).

**Next improvement (not done in this step):** for case 14 the tool's text summary has no import rows, so Claude said it could only point to the widget. The data was right on screen; the text should also say "1 import, finished, 6 of 6 rows".

## Test results

- Phase 1 copy, full suite: 434 passed, 4 failed of 438. All 4 were `Test timed out in 60000ms` (Neon from home); re-run alone: `create-order.test.ts` and `tenancy/events.test.ts` 15/15 passed.
- After the dashboard work, full suite: **446 passed, 1 failed of 447** (2549 s). The failure was real: `widgets-orders.test.ts` C-T1 pins which tools link a widget and did not know the three dashboard tools. Fixed the list; re-run 3/3 passed.
- `test/dashboard.test.ts`: 9/9 passed (verbose run).
- After the first-pass fixes (descriptions, chart size): the 8 files that read descriptions or widgets (`registry`, `skills-boundary`, `widgets-descriptions`, `injection`, `dashboard`, `widgets-build`, `widgets-sales`, `report-tools`) 33/33 passed.
- `npm run typecheck` exit 0 (server and widgets), `bash scripts/check-architecture.sh`: R1 to R6 hold.
- Smoke test on production: SM-1 to SM-7 ok (401 without a token, protected-resource metadata, 404 without stack traces, version 1.19.0).

## Screenshots

Cropped: the client's left sidebar, with my other chats, is cut out of every image.

- `claude.png`: claude.ai, ben's company. Intent "how did we do last quarter?" → the **dashboard** (cards 601,320 / 30, period buttons, trend, top products, top customers; final pass), and intent "show me next quarter's sales forecast" → the **forecast chart** with three outlined estimate bars. Two intents, two different dashboard widgets.
- `chatgpt.png`: ChatGPT, ROZA's company. Intent "how did we do last quarter?" → the **dashboard** (304,170 / 24; final pass, chart at its fixed size), and intent "compare November with October" → the **comparison** cards and side-by-side table. Two intents, two different dashboard widgets.
- `CLAUDE1.PNG` to `CLAUDE4.PNG`, `GPT1.PNG` to `GPT7.PNG`: the first pass. `FINAL-CLAUDE-A.PNG` to `FINAL-CLAUDE-D.PNG`, `FINAL-GPT-A.PNG` to `FINAL-GPT-C.PNG`: the final pass.

## Work-checker

I ran the bootcamp's work-checker (`stepcheck --live`, report in `step-check.md`) before committing; the tests were already run above, so not again with `--run`. Its self-test passed 35 of 38 on my machine, so I checked every flag by hand:

| Flag | What I found |
| --- | --- |
| Postgres connection strings with passwords (6, in `.env.connector-step-19`, `.env.dev`, `.env.local`, `.env.step-19`, `.env.test`) | My local owner and connector files; `git check-ignore` confirms all five are ignored, and the only untracked env files git would add are `.env.example` and `.dev.vars.example` (placeholders) |
| A secret assigned in code (`auth.cli.ts`, line 25) | A placeholder for the Better Auth CLI only (schema generation, in-memory database), the same line as steps 17 and 18. Deployed secrets were generated with `crypto`, sent with `--secrets-file` and the file deleted |
| Still names `learn-mcp-step-18` | Only `cloudflare.config.ts` line 99, a comment naming the **Neon project** `learn-mcp-step-18`, which holds branch `step-19`. Every Worker, D1, KV, queue and Workflow name is step 19 (`test/config.test.ts` CF-1) |
| A schema has `orgId` and `userId` (`src/outbox.ts`, line 36) | The tenant envelope of a queue message, built by the server, never a tool input; the three new tools refuse an `orgId` (DB-1) |
| A migration grants BYPASSRLS | Only the word in comments; the role is created `NOBYPASSRLS` (`db/migrations/0005_connector_role.sql`, line 27) |
| Live server answered 403, no `resource_metadata` | Cloudflare's bot protection answers the checker's script before the Worker runs (same as steps 17 and 18). `curl -X POST` to the same URL got **401**, and the smoke test's SM-1 and SM-2 got 401 with `resource_metadata` |

## Practice

Practice:

## Reflection

- What I learned: generative UI does not mean the model draws the screen. The model only picks the tool and the parts; my server builds every block from approved parts with the company's own data and checks it before it leaves, so the same question can safely show a different screen in each company.
- What was hard, and how I got past it: the first eval pass showed Claude choosing the comparison instead of the dashboard, saying no tool could list my imports, and ChatGPT drawing a giant chart. I did not guess: I checked every number against Neon, then fixed the tool descriptions and the chart size and re-tested.
- What I will learn next on my own: how to measure tool choice with an automated eval over many prompts, so I can see whether a description change really helps both Claude and ChatGPT before a release.
