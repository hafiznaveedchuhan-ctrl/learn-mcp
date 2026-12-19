https://learn-mcp-step-20.hafiznaveedchuhan.workers.dev/mcp

# Step 20 notes: Billing and distribution

Live server: https://learn-mcp-step-20.hafiznaveedchuhan.workers.dev/mcp (Worker `learn-mcp-step-20`, version `7c772784-cc69-49d0-a34c-131a2a96cc25`, deployed 2026-12-19)
Route: On my own
Hours: in class 0 · at home 8 · total 8

Check it with no sign-in:

| Request | Expected | Result |
| --- | --- | --- |
| `POST /mcp` without a token | 401 | **401** |
| `GET /plans` | 200, static plan table, no checkout | **200**, "$29 / month", "$99 / month" |
| `POST /stripe/webhook` with no or a bad signature | 400, nothing written | **400** |

## In one paragraph

Stockroom can now charge its customer companies. Every company has a plan (Free, Team or Business) and a monthly allowance of **units**. The server checks the plan before **every** tool call. An owner or admin upgrades from the chat. The payment happens on **Stripe's own Checkout page**, never in the chat. The plan changes **only** when a **signed Stripe webhook** confirms the payment. I tested the whole loop live in ChatGPT in Stripe test mode: Free 0/300 → Checkout → card 4242 → **Team 0/5,000**. The same server, meter and plan widget work in Claude.

## Submission checklist → evidence

| Checklist item | Evidence |
| --- | --- |
| Code for this step is in `step-20-billing-and-distribution/` and pushed | commits `3426db5` (copy), `1c8f3c2` (architecture rules first), `9a27a76` (billing) |
| No secrets committed | `.env.stripe`, `.env.step-20`, `.env.dev`, `.env.test` and `.dev.vars` are all git-ignored (`git check-ignore`). Worker secrets were set with `--secrets-file` (file deleted after) and by me with `npx cf workers secrets update`. Price ids are not secrets and are in `src/environments.ts` |
| Deployed, `/mcp` works | table above; `claude.png`, `chatgpt.png` |
| Stripe test mode only, webhook verifies signatures | `stripeClient()` refuses any key that isn't `sk_test_`. The webhook runs `constructEventAsync` on the raw body (BL-6). Stripe dashboard: sandbox destination `learn-mcp-step-20`, 3 events |
| Billing tests | `test/billing.test.ts` BL-1 to BL-12, **12/12 pass** (list below) |
| Upgrade through URL-mode elicitation (or link fallback); costly action confirms first | `upgrade_plan`: URL-mode `elicitUrl` for clients that declare `elicitation.url`, a link otherwise (BL-2). ChatGPT got the link fallback (`chatgpt-upgrade.png`). A report using 2% or more of the month asks first (BL-12) |
| DISTRIBUTION.md | [DISTRIBUTION.md](DISTRIBUTION.md) |
| Tenant isolation | section below; BL-3, BL-8, cross-tenant suite |
| Works in Claude | `claude.png` (limit reached), `claude-plan-at-limit.png`, `claude-upgrade.png` |
| Works in ChatGPT | `chatgpt-free-plan.png`, `chatgpt-upgrade.png`, `chatgpt-checkout-done.png`, `chatgpt.png` |
| Screenshots: limit reached, get_my_plan after an upgrade | Claude: limit reached (`claude.png`) and upgrade to Checkout (`claude-upgrade.png`); ChatGPT: upgrade completed, `get_my_plan` shows Team (`chatgpt.png`) |

## What I built, by README instruction

| README instruction | What I built | Proof |
| --- | --- | --- |
| 1. Copy step 19 | Own Worker, D1 `learn-mcp-step-20-auth`, KV, 4 queues (2 + DLQs), Workflow `learn-mcp-step-20-sales-report`, two Hyperdrive configs (caching off), Neon branches `step-20` and `step-20-dev` | `test/config.test.ts` |
| 2. Plan design | `src/plans.ts`: plans, prices and units per tool in **one** file | BL-10 |
| 3. Data and Stripe | Migration `0019_billing.sql`: `company_plans`, `checkout_sessions`, `stripe_events`, RLS forced, TRUNCATE revoked, two owner-owned lookup functions that return only an `org_id`. `src/billing.ts` (new rule **R7**: the only file that reads the Stripe secrets): Checkout Session + webhook. `scripts/stripe-setup.ts`: makes the two test prices once (idempotent by `lookup_key`; a second run printed "already exists" with the same ids) | BL-2 to BL-6 |
| 4. Plan check on every call | `src/company-usage.ts`: Durable Object `CompanyUsage`, one per company (`org:<orgId>`, named only in `src/user-state-client.ts`, rule R3). `src/plan-gate.ts`, called inside `audited()` before every tool: reserves units, refuses clearly at the limit, gives units back when a call is refused or only asks for confirmation. `get_my_plan` + the "Your plan" widget, `upgrade_plan` (owner/admin only). The import consumer and the report Workflow re-check the plan at run time | BL-7 to BL-12 |
| 5. Billing attack tests | `test/billing.test.ts` | 12/12 |
| 6. Distribution | DISTRIBUTION.md: Claude directory checklist (C1 to C19), ChatGPT checklist (O1 to O13), privacy policy and terms drafts, reviewer test account plan, the `UPSELL=off` ChatGPT build, 5 positive and 3 negative test cases, listing copy, screenshot plan, "still missing" list (9 items) | DISTRIBUTION.md |
| 7. Deploy and test | Migration 0019 applied to both databases on `step-20` ("Applied 1 migration(s); 18 already ran", twice). Stripe webhook destination created. Live upgrade in ChatGPT, plan and meter in Claude | screenshots |

Run it: `npm install`, `npm run dev`, `npm test` (one run at a time), `npm run typecheck`, `bash scripts/check-architecture.sh`, `npm run deploy`. Stripe prices: `node --env-file=.env.stripe scripts/stripe-setup.ts`.

## The billing attack tests

| Test | What an attacker or bad luck tries | What happens |
| --- | --- | --- |
| BL-1 | A member (not owner/admin) starts a checkout | Refused (HTTP 403 at the scope check), no session row, Stripe never called |
| BL-2 | An admin upgrades | Session recorded for **their** company; link for a plain client, URL elicitation for one that declared it |
| BL-3 | Webhook metadata names company B | Only company A changes, the company whose session it is |
| BL-4 | Stripe delivers the same event twice | Applied once (event id stored once) |
| BL-5 | An older event arrives after a newer one | Changes nothing |
| BL-6 | Bad, missing or tampered signature | 400, nothing written; an unknown session changes nothing |
| BL-7 | 20 simultaneous calls with 5 units left | Exactly 5 run, 15 refused, the plan can still be read |
| BL-8 | Company A uses units | B's count never moves |
| BL-9 | Plan cancelled while an import is queued and a report waits | Both stop at their next check, with a recorded reason |
| BL-10 | A new tool without a price | Fails: every tool has units; `get_my_plan` and `upgrade_plan` are free |
| BL-11 | Free company starts an import or report | Refused with the plans link, units given back |
| BL-12 | A report that eats 2%+ of the month | Asks first; asking costs nothing |

## My decisions

**Units, not calls.** A call costs what it costs Stockroom to run it (Neon, Workers AI, Queues, Workflows):

| Tool kind | Units |
| --- | --- |
| Normal read or write | 1 |
| Search by meaning (Workers AI embedding + pgvector) | 3 |
| Bulk import, per started 100 rows | 5 |
| Sales report, per month covered (a year = 120) | 10 |
| `get_my_plan`, `upgrade_plan` | 0, so a blocked company can always see its plan and upgrade |

| Plan | Price (test mode) | Units / month | Imports and reports |
| --- | --- | --- | --- |
| Free | $0 | 300 | no |
| Team | $29 | 5,000 | yes |
| Business | $99 | 25,000 | yes |

- **A Durable Object per company counts usage.** It handles one call at a time, so the limit can't be beaten by sending calls in parallel (BL-7). Neon stays the source of truth for the plan; the object caches it.
- **The plan changes only by a signed webhook, never by the tool.** The live test proved it. After `upgrade_plan` Stripe showed only `checkout.session.created` and the company stayed Free. It moved to Team only after the payment finished.
- **The company comes from our own record, never from Stripe metadata.** The webhook looks up the session or subscription we stored for the signed-in company (BL-3).
- **Odd ids are ignored, not retried forever.** Stripe ids are checked against their shape before they touch the database, so a strange event gets 200 "ignored" instead of an endless 500 retry loop.
- **Billing rows live in the shared database for every company**, enterprise ones included: billing is Stockroom's own record. RLS still scopes every row to its company.
- **`UPSELL` switch for ChatGPT.** OpenAI's plugin rules don't allow selling digital subscriptions inside a listed plugin. `UPSELL=off` therefore removes `upgrade_plan` and the upgrade hint for a ChatGPT listing build. This test deployment has it `on`.
- **Architecture rules first, code second.** R3 (Durable Object names) and the new R7 (Stripe secrets) were committed on their own (`1c8f3c2`) before the billing code.
- **Kept `compatibilityDate` 2026-12-04** (from step 19), because the Vitest plugin rejects newer dates.
- **No new Neon test branch.** The account reached the Neon branch limit, and earlier steps' branches stay for grading, so the test databases live on `step-20-dev`.
- **R7 covers `src/` only.** `scripts/stripe-setup.ts` reads the key from the git-ignored `.env.stripe` and never runs inside the Worker.

## Tenant isolation

- Plans and usage are **per company**. The Durable Object name comes from the verified token's company, never from tool input. One company's usage never counts against another's (BL-8). In Claude, Ben's company showed 1 of 300 used while the ChatGPT company had its own separate count.
- Billing tables carry `org_id` with RLS forced. The webhook can't choose a company; it finds it through our own session or subscription record (BL-3).
- The cross-tenant suite passes with the two new tables (`test/leaks.test.ts`, `test/tenancy/*`, `test/data-matrix.test.ts`). The two lookup functions are allowlisted by name and shape: text in, one text out, no rows.

## Tests

- **Full suite, run 1:** 459 tests, **440 pass, 19 fail**. 12 failures were real:
  - tool lists and table counts not yet updated for the two new tools and the two new tables
  - the SECURITY DEFINER check
  - TRUNCATE still allowed for the owner
  - Lahore's billing row showing up in the shared database

  The other 7 were 60-second timeouts on Neon.
- **After the fixes:** the 15 failing files plus `billing.test.ts` gave **121/125**. I fixed the last 2 real failures (`upgrade_plan` is a writer; Lahore sees only its own plan row in the shared database). Those 4 files then gave **45/45**.
- **CI (GitHub Actions) ran the whole suite: success** on commit `9a27a76` (`step-20 tests and architecture check`), so all 459 tests pass together in one run, not only file by file.
- `npm run typecheck`: 0 errors. `check-architecture`: **R1 to R7 hold**. CI (`step-20-tests.yml`, secret `STEP20_TEST_DATABASE_URL`) runs the full suite on every push to this step.

## Testing in the clients

**ChatGPT** (custom MCP server), the full upgrade loop:

1. `chatgpt-free-plan.png`: "What plan is my company on?" → **Free, 0 of 300**, plan widget with "See plans".
2. `chatgpt-upgrade.png`: "Upgrade my company to the Team plan" → ChatGPT asked permission before running `upgrade_plan`, then gave a Stripe Checkout link (link fallback).
3. `chatgpt-checkout-done.png`: paid with test card 4242 → the server's thank-you page.
4. `chatgpt.png`: after the webhook → **Team, 0 of 5,000, imports and reports included**.

**Claude** (claude.ai, custom connector, Ben's company on Free):

- `claude.png`: **the usage limit reached.** "Show my last 5 orders" → `list_orders` **refused**, and the plan widget shows **300 of 300 units used, 0 left. The limit is reached: new requests are refused until usage starts again** (2027-01-01 UTC), with "See plans".
- `claude-plan-at-limit.png`: at the limit, "What plan is my company on?" still answers (`get_my_plan` costs 0 units): Free, 300 of 300, 0 left.
- `claude-upgrade.png`: "Upgrade my company to the Team plan" → `upgrade_plan` opened the Team Stripe Checkout page; Claude says payment happens on Stripe's page, not in the chat.
- `claude-tools.png`: Claude lists the tools and the plan link.
- `plans-page.png`: the public `/plans` page that "See plans" opens.

**How the limit was reached for the screenshot (honest note).** Free's heaviest allowed call costs 3 units, so reaching 300 by chat takes 100+ calls, and production has no route to fill usage, on purpose. So for a few minutes I deployed a **temporary** route on a long random path, with no input, that called the Durable Object's test-only `setUsedForTest(300)` for Ben's company only (version `21a6a34e`). Right after it answered "ok" I redeployed the clean code (version `7c772784`): the route now answers **404**, `/mcp` still **401**, and the route was **never committed** (`src/index.ts` has no diff). The refusal and the widget in `claude.png` are the real production code path. The same limit is also proven by BL-7 and BL-11.

## From test mode to a paying client: what is left

What this step proves works today: plans, the meter, the upgrade, the signed webhook and tenant isolation, all live on Cloudflare, in Claude and ChatGPT. To charge real money for a client, only these steps remain (details in DISTRIBUTION.md, "Still missing"):

1. Stripe **live mode**: live keys and a new live webhook secret, set with `npx cf workers secrets update`, never in a file or a chat.
2. A real domain and published privacy policy and terms pages (drafts are in DISTRIBUTION.md).
3. The Stripe **customer portal** for cancel, downgrade and card changes (the webhook already handles `customer.subscription.updated` and `deleted`).
4. Separate builds per store: `UPSELL=on` for Claude and the web, `UPSELL=off` for a ChatGPT listing.
5. The directory submissions (Claude C1 to C19, ChatGPT O1 to O13).

The billing logic stays the same in live mode. The one guard to change is in `stripeClient()`, which refuses any key that isn't `sk_test_` on purpose: going live is then a deliberate, reviewed change, never an accident.

## Practice

## Reflection

- **What I learned:** this step turned my MCP server from a demo into a product a client can sell. I learned that payments are a **trust problem before they are a code problem**. The model must never be able to change a plan, so `upgrade_plan` only opens Stripe's own Checkout page. The plan changes only when a **signed** Stripe webhook proves the payment, matched to the session my server recorded for that company, applied **once** (duplicate events) and **in order** (an older event can't undo a newer one). The meter has to hold under attack too: a Durable Object per company let exactly 5 of 20 parallel calls through with 5 units left, and one company's usage can never touch another's. Pricing in **units by real cost** (1 for a query, 3 for an AI search, 10 per report month) means a client's price list protects their Cloudflare and Neon bill instead of guessing. And distribution is part of the build: the same server needs a different build for each store's rules (`UPSELL=off` for ChatGPT). As an FDE, I can now walk a client from "it works in chat" to "it takes payments safely", and show them the tests that prove each risk is covered.
- **What was hard and how I got past it:** two moments taught me to read evidence before I change code. First, the full suite showed 19 failures out of 459. Instead of rerunning and hoping, I sorted them: 12 were real (lists and counts my new tools and tables had changed, a security check, a TRUNCATE right) and 7 were Neon timeouts. I fixed the real ones and re-ran only those files: 121/125, then 45/45. Second, live in ChatGPT the plan stayed Free after `upgrade_plan`. It looked like a bug, but Stripe's event log showed only `checkout.session.created`: the payment simply wasn't finished. After paying with test card 4242 the webhook moved the company to Team. The "bug" was the security design working: no payment, no plan change.
- **What I will learn next on my own:** taking a real client from test to live mode: Stripe live keys and webhook-secret rotation, the customer portal for cancel and downgrade, invoices, and what to do with `past_due` (a grace period before features stop). Then I will prepare a real directory submission from DISTRIBUTION.md, so a client's MCP app can be listed in Claude and ChatGPT and start earning.
