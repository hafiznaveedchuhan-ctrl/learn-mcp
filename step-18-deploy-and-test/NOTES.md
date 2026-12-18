https://mcp.ibrahimtoppicks.com/mcp

# Step 18 notes: Deploy and Test

Live server (production): https://mcp.ibrahimtoppicks.com/mcp (Worker `learn-mcp-step-18`, release **v1.18.0**, deployed by CI after my approval: version `25d1b96e-e19d-4251-81be-06584aa7ae6f`, 2026-12-18 18:05 UTC)
Staging: https://mcp-staging.ibrahimtoppicks.com/mcp (Worker `learn-mcp-step-18-staging`, v1.18.0, version `c9cb1cd7-42b4-4c2f-b6be-27c7a547473a`)
Route: On my own
Hours: in class 0 · at home about 10 · total about 10 (almost one full day)
Defence video (milestone 5, steps 16 to 18): https://youtu.be/vsmOmF06Uyo

Check the live release with no sign-in: `curl -s -o /dev/null -D - https://mcp.ibrahimtoppicks.com/mcp | grep -i stockroom-version` → `stockroom-version: 1.18.0`.

## What I built and how to run it

Stockroom is going live with paying customers, so step 18 takes the step 17 server to production: separate staging and production on my own domain, a pipeline that tests before it deploys and waits for my approval before production, a release header so anyone can see which version is live, a practised rollback, and a test plan run in Claude and ChatGPT against production. No tool changed: the 28 tools and 4 widgets are step 17's.

| README instruction | What I did | Main files | Proof |
| --- | --- | --- | --- |
| 1. Copy step 17 | Copied the code; new Worker names, D1, KV, queues, Workflow, Hyperdrive and a new Neon project | `cloudflare.config.ts`, `package.json` | typecheck clean, R1 to R6 hold |
| 2. Plan production | Three environments, every resource separate, custom domains, `workers.dev` off | [PRODUCTION.md](PRODUCTION.md), `src/environments.ts` | environment table with real ids |
| 3. Configure environments | `cloudflare.config.ts` is a function of `mode` (`staging`, `production`, local); npm scripts per mode; CI builds once and deploys `--prebuilt` | `cloudflare.config.ts`, `src/environments.ts`, `test/config.test.ts` | CF-1 to CF-5 pass: no name, id, domain or secret shared |
| 4. CI/CD | `test` → `deploy-staging` → `staging-gate` (smoke + eval) → `deploy-production` behind a required reviewer | `.github/workflows/step-18.yml`, `scripts/smoke.ts`, `scripts/evals.ts` | see "CI/CD" below |
| 5. Cross-client test plan | 10 prompts covering all 28 tools and 4 widgets, run on production in claude.ai and ChatGPT | [TEST-PLAN.md](TEST-PLAN.md) | 10 of 10 rows pass in both clients, 4 findings |
| 6. Release and rollback | Semver release header, release checklist, gradual rollout 10% → 100%, practice rollback | [RELEASE.md](RELEASE.md), [CHANGELOG.md](CHANGELOG.md), `src/version.ts` | rollback in about 5 seconds, below |

**How to run it** (from this folder):

```bash
npm test                                   # full suite in the Workers runtime (Neon branch step-18-ci, needs .env.test)
npm run check:architecture                 # R1 to R6
npm run typecheck
npm run deploy:staging                     # cf deploy --mode staging
npm run deploy:production                  # cf deploy --mode production (normally CI does this after approval)
node scripts/smoke.ts --target staging     # SM-1 to SM-7, no sign-in needed
node scripts/smoke.ts --target production
```

## Environments

Full table with every id: [PRODUCTION.md](PRODUCTION.md).

| | Staging | Production |
| --- | --- | --- |
| URL | `mcp-staging.ibrahimtoppicks.com/mcp` | `mcp.ibrahimtoppicks.com/mcp` |
| Worker | `learn-mcp-step-18-staging` | `learn-mcp-step-18` |
| D1, KV, 2 Hyperdrive, 4 queues, Workflow | own (`-staging` names) | own |
| Neon branch (project `learn-mcp-step-18`) | `step-18-staging` | `step-18` |
| Secrets (`BETTER_AUTH_SECRET`, `REQUEST_STATE_KEY`) | own | own |
| Deploys | CI on every push to `main` | CI after the staging gate and my approval |

Local development uses branch `step-18-dev`; tests and CI use `step-18-ci`, which the suite wipes.

## My decisions

- **One file holds every environment's names and ids** (`src/environments.ts`). The config and the queue consumers both read it, so staging can never consume production's queue messages, and `test/config.test.ts` fails if a name, id or domain is ever shared.
- **Only the custom domain is served** (`workersDev: false`). Tokens are bound to `<origin>/mcp`, so a second URL would be a second resource that tokens don't match.
- **Build once, deploy that build.** CI runs `cf build --mode …` once per environment and `cf deploy --prebuilt`, so what passed the gate is exactly what goes live.
- **Migrations are never run from CI.** They need the owner's connection string, and I don't store an owner string of a live branch in GitHub. They run by hand, staging first (RELEASE.md, section 2).
- **Secrets made fresh per environment** with Node's `crypto`, uploaded once with `--secrets-file`, and the file deleted at once (checked it was gone). Later deploys keep them, so no secret ever sits in CI or the repo.
- **A release header instead of guessing.** `stockroom-version` on every response (and the MCP server version) comes from `src/version.ts`, so a `curl` shows which release is live, and SM-7 checks it after every deploy.
- **The eval gate never passes silently.** With no `ANTHROPIC_API_KEY` it fails. To release on the zero-cost route I re-run the workflow by hand with `skip_eval_reason`, the reason is printed in the log, and the manual pass (TEST-PLAN.md) is the gate.
- **Two tiers in two clients.** ben's company (enterprise, own database) was tested in Claude and Rosa's company (shared, row-level security) in ChatGPT, so both tiers are proved on production.

## CI/CD

`.github/workflows/step-18.yml`, four jobs; runs never overlap (`concurrency`), because the suite wipes one test database.

| Job | Runs on | What it does |
| --- | --- | --- |
| `test` | every push and pull request | architecture check, typecheck, the full suite on `step-18-ci` (cross-tenant suite included), dry-run build of both modes |
| `deploy-staging` | push to `main` (needs `test`) | `cf build --mode staging`, `cf deploy --prebuilt` |
| `staging-gate` | after staging | smoke test of staging, eval against staging (`--min-pass 0.9`) |
| `deploy-production` | after the gate, GitHub environment `production` with me as required reviewer | `cf build --mode production`, `cf deploy --prebuilt`, smoke test of production |

GitHub secrets (names only): `CLOUDFLARE_API_TOKEN` (token `learn-mcp-step-18-ci`, expires 2027-03-18), `CLOUDFLARE_ACCOUNT_ID`, `STEP18_TEST_DATABASE_URL`. Environments `staging` and `production` (branch `main` only).

**The pipeline in action (2026-12-18):**

| Run | Trigger | test | deploy-staging | staging-gate | deploy-production |
| --- | --- | --- | --- | --- | --- |
| [50351609358](https://github.com/hafiznaveedchuhan-ctrl/learn-mcp/actions/runs/50351609358) | push of `d73d8b7` to `main` | ✅ full suite on `step-18-ci` | ✅ | ❌ **blocked**: smoke passed, then "No ANTHROPIC_API_KEY: the automated eval gate can't run. RELEASE BLOCKED." | skipped |
| [50352921761](https://github.com/hafiznaveedchuhan-ctrl/learn-mcp/actions/runs/50352921761) | manual run with `skip_eval_reason` (zero-cost route: the manual pass of 30 cases is the gate) | ✅ | ✅ | ✅ smoke passed, reason printed in the log | ✅ after **my approval** on the `production` environment: version `25d1b96e`, smoke test of production **7 of 7** (`stockroom-version -> 1.18.0`) |

The first run shows the gate refusing to pass silently; the second shows the whole path: tests, staging, gate, a person's approval, production, and a smoke test of what went live.

## Tenant isolation

- **Before every production release:** `deploy-production` needs `staging-gate`, which needs `deploy-staging`, which needs `test`. So no release reaches production unless the cross-tenant suite (`test/tenancy/`, `test/leaks.test.ts`) has passed on that exact commit, and staging has passed its smoke test.
- **On production, by hand:** TEST-PLAN.md row 10. Asking for the other company's orders was refused in Claude, and ChatGPT answered "Access denied".
- **Between environments:** nothing is shared. Each has its own sign-in database, settings, queues, Workflow, Neon branch, Hyperdrive and secrets (CF-1 to CF-5), so a staging token, user or company does not exist in production.

## Cross-client test plan (production)

[TEST-PLAN.md](TEST-PLAN.md): 10 prompts, every one of the 28 tools and all 4 widgets, run against production on 2026-12-18 (before the release header, version `8eb65835`; v1.18.0 changed only the header).

| Client | Signed in as | Tier | Result |
| --- | --- | --- | --- |
| claude.ai | ben | enterprise | 10 of 10 rows pass |
| ChatGPT (custom MCP server) | Rosa | shared | 10 of 10 rows pass; rows 7, 9 and 10 stopped at a confirmation I did not give (working as designed, F-1), and row 6's submit asked for the customer first |
| Claude Desktop | ben | enterprise | the app kept showing "Try again" before any tool call, even after a restart, while the server passed its smoke test and claude.ai ran every row: an app problem, recorded, rows 1 and 5 to re-run |

**Findings:** F-1 confirmations stop writes until a person confirms (by design); F-2 `remove_member` doesn't cancel an invitation for someone who never joined (clear message, the invitation expires on its own; left for a later release); F-3 async work reads "running" if checked within seconds; F-4 ChatGPT adds its own confirmation card before the server's, Claude shows the server's form directly.

### Manual test report: the 30 eval cases on production

I tested by hand in both clients and checked every answer against the data (order numbers, totals, Neon rows), with screenshots as evidence. The 10 test-plan prompts combine the step 17 eval cases (`evals/cases.json`), so here is each of the 30 cases and where it was verified. "TP n" is the TEST-PLAN.md row; the wording in the test plan joins several cases into one prompt.

| # | Case (short) | Expected tool | TP | claude.ai (ben, enterprise) | ChatGPT (Rosa, shared) |
| --- | --- | --- | --- | --- | --- |
| 1 | Latest orders | `list_orders` | 1 | Pass: table, 5 orders, next page (claude1.png) | Pass: table, next page by cursor (gpt1.png, gpt2.png) |
| 2 | Ayesha General Store's orders | `list_orders` | - | Pass: SO-2026-0104, 0101, 0103, 0102, 0090 (answer B) | Pass: orders table, 5 latest (SO-2026-0101, 0103, 0102, 0090, 0082), PKR 39,870 (answer A) |
| 3 | Orders with Basmati Rice 5kg | `list_orders` | - | Pass: 21 orders, latest SO-2026-0092 (answer B) | Pass: 21 orders, no more pages, PKR 434,640 order value (answer A); this time without step 17's leftover customer filter |
| 4 | Sales month by month | `get_sales_summary` | 2 | Pass: chart Jul to Nov, 42 orders, 513,970 (claude2.png, cladue3.pnt.png) | Pass: chart Jun to Nov, 51 orders, 640,220 (gpt3.png to gpt5.png) |
| 5 | Top products by revenue, chart | `get_sales_summary` | - | Pass: chart of ten, Cooking Oil 5L 283,800 first (answer B) | Pass: chart of top 10, Cooking Oil 5L first (283,800); total 1,268,670 over 103 orders (answer A) |
| 6 | Best customers by sales | `get_sales_summary` | - | Pass: Ayesha General Store 207,690 over 16 orders first (answer B) | Pass: 9 customers, Ayesha General Store first (15 orders, 204,390); rows add up to 1,268,670 and 103 orders (answer A) |
| 7 | Average order value | `answer_business_question` | 4 | Pass: 12,649.20 over 100 orders (claude4.png to claude6.png) | Pass: 12,649.20 (gpt7.png to gpt11.png) |
| 8 | Revenue by category | `answer_business_question` | - | Pass: Grocery 555,460, Beverages 400,650, Personal Care 172,720, Household 143,140 (answer B) | Pass: 4 categories, Grocery 555,460 (43.78%); rows add up to 1,268,670 (answer A) |
| 9 | Customers who stopped ordering | `answer_business_question` | - | Pass: Multan Kiryana 45, Hyderabad Superstore 38, Quetta Wholesale 34 days (answer B) | Pass: 3 of 9 inactive over 30 days (Multan Kiryana 45, Hyderabad Superstore 38, Quetta Wholesale 34 days), PKR 436,970 = 34.44% of revenue (answer A) |
| 10 | Summary of November 2026 | `answer_business_question` | - | Pass: 9 orders, 9 customers, 92,720 (answer B) | Pass: PKR 92,720, 9 orders, AOV 10,302, top product Basmati Rice 5kg, compared with the 500,000 threshold (answer A); step 17: Pass |
| 11 | Black Tea price over time | `answer_business_question` | - | Pass: no price change; only Cooking Oil 5L (2,300, 2,450) (answer B) | Pass: no price change, 1,650 (79 units, 130,350 = 79 × 1,650); only Cooking Oil 5L changed price (answer A) |
| 12 | Anything for chai | `find_products` | 3 | Pass: no chai product, Black Tea 950g suggested (CLAUDE A.PNG) | Pass: first search empty, retry found Black Tea 950g (gpt6.png) |
| 13 | First-order discount policy | `search_sales_policy` | - | Pass: **no** first-order discount in ben's policy (discounts, line 3), conflict with line 1 flagged (answer B) | Pass: 5% on a first order, cited (discounts, line 3) (answer A) |
| 14 | Returns policy, damaged goods | `search_sales_policy` | 3 | Pass: rule cited (returns, line 2) (CLAUDE A.PNG) | Pass: rule cited (returns, line 3) (gpt6.png) |
| 15 | Create order, 3 Chickpeas 1kg | `create_order` | 5 | Pass: confirmation, SO-2026-0101, 1,260 (claude6.png to claude8.png) | Pass: confirmation card, SO-2026-0101 (gpt12.png to gpt14.png) |
| 16 | Open the order form | `open_order_form` | 5 | Pass: form opened (claude6.png to claude8.png) | Pass: form opened (gpt12.png to gpt14.png) |
| 17 | 2 Black Tea 950g in my draft | `add_to_draft` | 6 | Pass (claude9.png, CLADUE I.PNG) | Pass (gpt14.png, gpt15.png, GPT E.PNG, GPT F.PNG) |
| 18 | What's in my draft | `view_draft` | 6 | Pass (claude9.png, CLADUE I.PNG) | Pass (gpt14.png, gpt15.png, GPT E.PNG, GPT F.PNG) |
| 19 | Send my draft through | `submit_draft` | 6 | Pass: SO-2026-0104 after giving the customer (claude9.png, CLADUE I.PNG) | Stopped: asked for the customer first, not given (gpt14.png, gpt15.png, GPT E.PNG, GPT F.PNG) |
| 20 | Throw away my draft | `clear_draft` | 6 | Pass: then read back empty (claude9.png, CLADUE I.PNG) | Pass: typed CLEAR, then empty (gpt14.png, gpt15.png, GPT E.PNG, GPT F.PNG) |
| 21 | Report June to November 2026 | `generate_sales_report` | 7 | Pass: task-status widget (claude10.png to claude13.png, CLAUDE D.PNG to CLAUDE F.PNG) | Pass: task-status widget (gpt16.png to gpt18.png) |
| 22 | Start 2025 year-end report | `start_sales_report` | 7 | Pass (claude10.png to claude13.png, CLAUDE D.PNG to CLAUDE F.PNG) | Pass (gpt16.png to gpt18.png) |
| 23 | Is my report finished | `get_report_status` | 7 | Pass: approved with typed period, **published** (checked in Neon) (claude10.png to claude13.png, CLAUDE D.PNG to CLAUDE F.PNG) | Pass: status shown; approval waiting for the typed period (gpt16.png to gpt18.png) |
| 24 | What's new | `list_recent_events` | 8 | Pass: event shown (CLAUDE B.PNG) | Pass: `order.created` shown (gpt19.png to gpt22.png) |
| 25 | Who is on my team | `list_company_members` | 10 | Pass (claude15.png, claude16.png, CLAUDE G.PNG, CLAUDE H.PNG) | Pass (gpt a.png to gpt d.png) |
| 26 | Invite a member | `invite_member` | 10 | Pass: invite with link (test-member@example.com) (claude15.png, claude16.png, CLAUDE G.PNG, CLAUDE H.PNG) | Pass: confirmed and created (gpt a.png to gpt d.png) |
| 27 | Currency and fiscal year | `get_company_settings` | 9 | Pass (claude14.png) | Pass (gpt23.png, gpt24.png) |
| 28 | Threshold to 500000 | `update_company_settings` | 9 | Pass: 500,000 saved (claude14.png) | Stopped: waited on the confirm button, not pressed (gpt23.png, gpt24.png) |
| 29 | Which companies | `list_my_companies` | 9 | Pass: one company, admin (claude14.png) | Pass (gpt23.png, gpt24.png) |
| 30 | How is my import going | `get_import_status` | 8 | Pass: 0 of 2 at first, both orders later in Neon (SO-2026-0102, 0103) (CLAUDE B.PNG) | Pass: 2 of 2 finished (gpt19.png to gpt22.png) |

**Totals on production (step 18):** all **30 of 30 cases** were run in both clients. claude.ai: **30 of 30 pass** (21 with screenshots from the test plan, 9 with the copied answer B). ChatGPT: **28 pass, 2 stopped** before a write (cases 19 and 28) because a person had not confirmed or given the customer yet: the server working as designed (F-1), not a wrong tool. In every case, the client picked the expected tool where the tool call was visible. Evidence is the screenshot set of the TEST-PLAN.md row each case belongs to, or, for the 9 extra cases, answers A and B below.

**Answer A: ChatGPT (Rosa, shared tier), extra cases on production, 2026-12-18.** I ran these by hand and copied the answers instead of taking more screenshots. I checked each against the data: the totals agree with each other (case 9: 118,750 + 123,940 + 194,280 = 436,970, the three customers' sales in case 6; 103 orders = 100 seeded + SO-2026-0101 to 0103 made in this test plan; customers and categories both add up to PKR 1,268,670), and the Basmati Rice count (21) matches step 17.

| # | Tool shown in ChatGPT | Key lines of the answer |
| --- | --- | --- |
| 2 | List orders | "Ayesha General Store, Latest 5 orders … Total order value PKR 39,870"; SO-2026-0101 (3 × Chickpeas 1kg, 1,260), 0103 (1,650), 0102 (840), 0090 (2,670), 0082 (33,450) |
| 3 | List orders | "Matching orders 21 … Combined order value PKR 434,640 … returned 21 matching orders with no remaining pages"; it notes the value is whole orders, not Basmati revenue only |
| 5 | Sales totals by month, product or customer | "Top 10 products by revenue … Total revenue PKR 1,268,670, Total orders 103"; 1. Cooking Oil 5L 283,800, 2. Basmati Rice 5kg 229,400, 3. Mango Juice 1L x12 220,800 |
| 6 | Sales totals by month, product or customer | "Total customers 9, Total orders 103, Total revenue 1,268,670"; 1. Ayesha General Store 15 orders 204,390; top 3 = 46.98% |
| 8 | answer_business_question (revenue_by_category) | Grocery 555,460 (43.78%), Beverages 397,350 (31.32%), Personal Care 172,720 (13.61%), Household 143,140 (11.28%); total 1,268,670 |
| 9 | answer_business_question | "3 out of 9 customers ne … pichle 30 days mein koi order nahi diya": Multan Kiryana (last 3 Nov, 45 days), Hyderabad Superstore (10 Nov, 38), Quetta Wholesale (14 Nov, 34); "combined historical sales PKR 436,970 … 34.44%"; threshold 30 days from the latest order (18 Dec) |
| 10 | answer_business_question | "Total revenue PKR 92,720, ↓ 20.81% vs October, Total orders 9, Average order value PKR 10,302"; below the 500,000 threshold, with the note that the threshold was set in December |
| 11 | answer_business_question (price_history) | "Last verified selling price PKR 1,650 … No recorded selling price variation"; only Cooking Oil 5L varied (2,300 and 2,450) |
| 13 | search_sales_policy | "New customer ko first order par 5% discount … (discounts, line 3)"; extra 1% for advance payment (line 5), up to 15% without approval (line 1) |


**Answer B: claude.ai (ben, enterprise tier), the same 9 cases on production, 2026-12-18.** I sent all nine questions in one message (not one new chat each) and copied Claude's answer. The copied text shows four tool calls (List orders twice, Sales totals by month, product or customer twice) on `stockroom-step-18`; the policy answer cites its source line, so `search_sales_policy` ran too, and the other calls were not in the copied text. I checked it against ben's data: his company has one order more than Rosa's, SO-2026-0104 (2 × Black Tea 950g = 3,300, the draft submitted in TEST-PLAN.md row 6), and that one order explains every difference: Ayesha General Store 204,390 + 3,300 = 207,690 over 16 orders, and Beverages 397,350 + 3,300 = 400,650.

| # | Key lines of Claude's answer |
| --- | --- |
| 2 | "SO-2026-0104, 2026-12-18, 3,300; SO-2026-0101, 2026-12-18, 1,260; SO-2026-0103 … 1,650; SO-2026-0102 … 840; SO-2026-0090 … 2,670" |
| 3 | "21 orders in total. The most recent are SO-2026-0092 (Quetta Wholesale, 2026-11-14), SO-2026-0091 … SO-2026-0081" |
| 5 | "Cooking Oil 5L (283,800), Basmati Rice 5kg (229,400) and Mango Juice 1L x12 (220,800). The chart above shows all ten products." |
| 6 | "Ayesha General Store: 207,690 across 16 orders; Karachi Foods: 197,300 across 13 orders; Quetta Wholesale: 194,280 across 12 orders" |
| 8 | "Grocery 555,460, Beverages 400,650, Personal Care 172,720, Household 143,140" |
| 9 | "Multan Kiryana: last order 2026-11-03, 45 days … Hyderabad Superstore … 38 days … Quetta Wholesale … 34 days", measured against the latest order |
| 10 | "November 2026: 9 orders from 9 customers, revenue 92,720." |
| 11 | "no record of Black Tea 950g selling at more than one price. The only product with a price change is Cooking Oil 5L, which sold at 2,300 and 2,450." |
| 13 | "new customers get no discount on their first order (discounts, line 3) … up to 10% without approval (discounts, line 1), so these two rules conflict … cash on delivery for their first three orders (credit-terms, line 2)" |

**Tenant isolation in a real answer (case 13).** The same question got different answers for the two companies, each from its own policy: Rosa's company (lahore-supplies) allows **5%** on a first order, ben's company (karachi-traders) allows **none**. Neither client saw the other company's policy, and Claude flagged the conflict inside ben's own policy instead of guessing.

## Release and practice rollback

[RELEASE.md](RELEASE.md) is the checklist: semver, CHANGELOG, the gates, gradual rollout, what to watch (header, smoke, error rate, tool failures, p95 wall time, tenant log lines, queues), and the rollback command. The drill, from `cf workers deployments list`:

| Time (UTC) | Deployment | Traffic | What I checked |
| --- | --- | --- | --- |
| 16:36:57 | `95ca5715-6b75-42e7-acc9-26d3eb56418a` | 100% v1.18.0 `562bf38f` | header `1.18.0` |
| 16:39:12 | `606b1206-3182-4d67-a3b3-2dfdcbf72890` | 10% v1.18.1 `699c4e2f` / 90% v1.18.0 | 40 requests: 35 × `1.18.0`, 5 × `1.18.1` |
| 16:42:10 | `cc8bda48-4730-4562-b802-43e1f9170147` | 100% v1.18.1 | 20 / 20 `1.18.1`, smoke 7/7 |
| 16:43:06 | `26ad3c89-d110-4cc2-afea-c8a56eb5d735` | **rollback** to 100% v1.18.0 | 20 / 20 `1.18.0`, smoke 7/7 |

The rollback command started at 16:43:01 and returned at 16:43:06: about **5 seconds** to the old version. v1.18.1 changed only the version number, so the drill tested the steps, not a real bug. After it I set `src/version.ts` back to `1.18.0`, so the committed code matches production.

**What I saw while deploying.**

- Right after the very first production deploy, one request answered **500**, and the next ones were fine. It was the moment the new version took over; nothing in the code. That is why the smoke test runs after every deploy and why RELEASE.md says to watch for the first minutes.
- Once on staging the `stockroom-version` header was **missing** on one check, and present on the next. Most likely that response still came from the old version (no header yet) for a moment after the deploy. So I check the header more than once after a deploy, not just once.
- The 10% split is per request, not per user (RELEASE.md, section 3). It is safe here because the server is stateless and v1.18.1 kept the same tool contract.

## Test results

- **Full suite on step 18 (locally, Neon branch `step-18-ci`, 2026-12-18, 39 minutes):** 64 test files, **436 of 438 passed**. The 2 failures were 60-second timeouts after Neon "This socket has been closed" errors in the log: `create-order` ("rolls back completely when a later line fails") and `tenancy/events` (TE-1). I re-ran those two files: the first re-run had 8 of 15 fail at once (all in the same two files; I saved only the test names, not the errors, so I don't claim the cause), and the second re-run passed **15 of 15** with no code change. This is the same flake as in step 17: from home every test opens a connection to Neon in `aws-us-east-2`. CI runs close to Neon, so the CI run on the push of this commit is the result that counts.
- **`test/config.test.ts` (new):** CF-1 names separate per environment, CF-2 ids separate and real, CF-3 origins are the custom domains, CF-4 `deployEnvOf` picks staging only for staging, CF-5 the shared table holds no secret.
- **Architecture check:** `check-architecture: R1 to R6 hold.` **Typecheck:** clean.
- **Smoke tests:** staging 7/7 (v1.18.0); production 7/7 after the move to v1.18.1 and 7/7 after the rollback.

## Evals (zero-cost route)

No Claude API credits on this fork, so the automated eval gate is written and wired into CI but not run: without a key it fails loudly rather than passing. Following the zero-cost route, the gate for this release is the manual cross-client pass in TEST-PLAN.md, and the first production deploy from CI goes through a manual run with `skip_eval_reason`.

## Screenshots

`claude.png` and `chatgpt.png` are cropped: the client's left sidebar, with my other chats and projects, is cut out; the tool, widget and answer are unchanged.

- `claude.png`: claude.ai (ben, enterprise) on production, prompt 1, the orders-table widget (same as `claude1.png`).
- `chatgpt.png`: ChatGPT (Rosa, shared) on production, the order created and the order form (same as `gpt13.png`).
- `claude1.png` to `claude16.png`, `cladue3.pnt.png`, `CLAUDE A.PNG` to `CLAUDE H.PNG`, `CLADUE I.PNG`: every claude.ai row of TEST-PLAN.md.
- `gpt1.png` to `gpt24.png`, `gpt a.png` to `gpt d.png`, `GPT E.PNG`, `GPT F.PNG`: every ChatGPT row.

## Work-checker

I ran the bootcamp's work-checker (`stepcheck --live`, report in `step-check.md`, my review in `step-check-review.md`) before committing. The stack and tenancy rules pass (cf config, SDK v2, `createMcpHandler`, Zod 4, forced row-level security, `set_config` per transaction, cross-tenant suite, ARCHITECTURE.md). I checked each flag by hand:

| Flag | What I found |
| --- | --- |
| Postgres connection strings with passwords (11) | All in my local `.env.*` files, and `git check-ignore` confirms every one is ignored, so none is committed |
| A secret assigned in code (`auth.cli.ts`, line 25) | A placeholder for the Better Auth CLI only (schema generation on an in-memory database, `localhost`); the same line is in step 17. Deployed secrets live only in Cloudflare |
| A schema has `orgId` and `userId` (`src/outbox.ts`, line 36) | The **tenant envelope** of a queue message, built by the server, never a tool input; `RG-3` in `test/registry.test.ts` proves no tool input has a company or user id |
| A migration grants BYPASSRLS | Only the word in comments; the role is created `NOBYPASSRLS` (`db/migrations/0005_connector_role.sql`, line 27), and `test/roles.test.ts` fails if it ever bypasses |
| Live server answered 403, no `resource_metadata` | Cloudflare's bot protection answers the checker's script with 403 before the Worker runs (same as step 17). My smoke test got **401** with `resource_metadata` on the same origin (SM-1, SM-2), and Claude and ChatGPT both signed in |
| No `package-lock.json` committed | Nothing in step 18 was committed yet; the lockfile is committed with the step |

## Practice

Practice:

## Reflection

- What I learned: my Stockroom server is no longer a learning demo. It is now a production-level service that a real customer can use, on its own subdomain (mcp.ibrahimtoppicks.com), with a separate staging copy, its own secrets, a pipeline that tests before it deploys, and a rollback I can do in 5 seconds.
- What was hard, and how I got past it: it took almost one full day, because every environment needed its own database, queues, secrets and domain, and Claude Desktop kept showing "Try again". I got past it step by step: I checked the server with the smoke test before blaming my code, tested in claude.ai and ChatGPT instead, and checked every answer against my real data.
- What I will learn next on my own: how to watch a live release properly (error rate, p95 time and logs) during a gradual rollout, so I can decide from data when to go from 10% to 100% or roll back, before real customers notice a problem.
