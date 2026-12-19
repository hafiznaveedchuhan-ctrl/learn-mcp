https://learn-mcp-step-20.hafiznaveedchuhan.workers.dev/mcp

# Step 20 notes: Billing and distribution

Live server: https://learn-mcp-step-20.hafiznaveedchuhan.workers.dev/mcp (Worker `learn-mcp-step-20`, version `b9803bed-3671-4401-b769-486953d72983`, deployed 2026-12-19)
Route: On my own

Check it with no sign-in: `POST /mcp` without a token → **401**; `GET /plans` → **200** (static plan table, no checkout); `POST /stripe/webhook` with a bad signature → **400**.

## What I built and how to run it

Every Stockroom customer company now has a plan (Free, Team, Business), a monthly usage meter, and an upgrade path through Stripe **test mode**. The plan is checked on every tool call, and only a verified Stripe webhook can change it.

| README instruction | What I built | Proof |
| --- | --- | --- |
| 1. Copy step 19 | `step-20-billing-and-distribution/`: own Worker, D1 `learn-mcp-step-20-auth`, KV, 4 queues (2 + DLQs), Workflow `learn-mcp-step-20-sales-report`, two Hyperdrive configs (caching off), Neon branches `step-20` and `step-20-dev` | commit `3426db5`, `test/config.test.ts` |
| 2. Plan design | `src/plans.ts`: plans, prices, units per tool in one file (table below) | BL-10 |
| 3. Data and Stripe | Migration `db/migrations/0019_billing.sql` (`company_plans`, `checkout_sessions`, `stripe_events`, RLS forced, two owner-owned lookup functions that return only an `org_id`). `src/billing.ts` (rule R7: the only file that reads the Stripe secrets): Checkout Session, `POST /stripe/webhook` with `constructEventAsync` on the raw body. `scripts/stripe-setup.ts` makes the two test prices once (idempotent by `lookup_key`) | BL-2 to BL-6 |
| 4. Plan check on every call | `src/company-usage.ts`: Durable Object `CompanyUsage`, one per company (`org:<orgId>`, named only in `src/user-state-client.ts`, rule R3). `src/plan-gate.ts` runs inside `audited()` before every tool: reserve units, refuse clearly at the limit, give units back on refusal or confirmation. `get_my_plan` + plan widget, `upgrade_plan` (owner/admin, URL-mode elicitation to Checkout, link fallback). A report using 2% or more of the month asks first (form-mode confirmation). The import consumer and the report Workflow re-check the plan at run time | BL-7 to BL-12 |
| 5. Billing attack tests | `test/billing.test.ts` BL-1 to BL-12 | 12/12 pass |
| 6. Distribution | [DISTRIBUTION.md](DISTRIBUTION.md): Claude directory checklist (C1 to C19), ChatGPT checklist (O1 to O13), privacy policy and terms drafts, reviewer test account plan, the `UPSELL=off` ChatGPT build, test cases, listing copy, "still missing" list | DISTRIBUTION.md |
| 7. Deploy and test | Deployed, migration 0019 applied to both databases on `step-20`, Stripe webhook destination `learn-mcp-step-20` (3 events), live upgrade in ChatGPT | screenshots below |

Run it: `npm install`, `npm run dev`, `npm test` (one run at a time), `npm run typecheck`, `bash scripts/check-architecture.sh`, `npm run deploy`. Stripe prices: `node --env-file=.env.stripe scripts/stripe-setup.ts` (the key file is git-ignored).

## My decisions

**Units, not calls.** A call costs what it costs Stockroom to run:

| Tool kind | Units |
| --- | --- |
| Normal read or write | 1 |
| Search by meaning (Workers AI embedding + pgvector) | 3 |
| Bulk import, per started 100 rows | 5 |
| Sales report, per month covered (a year = 120) | 10 |
| `get_my_plan`, `upgrade_plan` | 0 (a blocked company can always see its plan and upgrade) |

| Plan | Price (test mode) | Units / month | Imports and reports |
| --- | --- | --- | --- |
| Free | $0 | 300 | no |
| Team | $29 | 5,000 | yes |
| Business | $99 | 25,000 | yes |

- **Usage counter in a Durable Object per company.** One object per company handles calls one at a time, so 20 simultaneous calls with 5 units left let exactly 5 through (BL-7). Neon stays the source of truth for the plan; the object caches it.
- **The plan changes only by webhook.** The company comes from the Checkout Session we recorded for the signed-in company, never from metadata (BL-3). Each Stripe event id is stored once (BL-4); an older event can't overwrite a newer plan (BL-5); a bad signature is a 400 and writes nothing (BL-6).
- **Billing rows live in the shared database for every company**, enterprise ones included: billing is Stockroom's own record. RLS still scopes every row to its company.
- **`UPSELL` switch.** OpenAI's plugin rules don't allow selling digital subscriptions inside a listed ChatGPT plugin, so `UPSELL=off` drops `upgrade_plan` and the upgrade hint for a ChatGPT listing build. This test deployment has it `on`.
- **Kept `compatibilityDate` 2026-12-04** (copied from step 19), because the Vitest plugin rejects newer dates.
- **No new Neon test branch.** The account reached the Neon branch limit, and earlier steps' branches stay for grading, so the test databases live on `step-20-dev`.
- **R7 covers `src/` only.** `scripts/stripe-setup.ts` reads the Stripe key from the git-ignored `.env.stripe`; it never runs inside the Worker.

## Tenant isolation

- Plan and usage are per company: the Durable Object name comes from the verified token's company, never from tool input. One company's usage never counts against another's (BL-8).
- Billing tables carry `org_id` with RLS forced. The webhook can't choose a company: it finds it through our own session or subscription record.
- The cross-tenant suite still passes with the two new tables (`test/leaks.test.ts`, `test/tenancy/*`, `test/data-matrix.test.ts`). The two lookup functions are allowlisted by name and shape (text in, one text out, no rows).

## Tests

- Full suite, run 1: 459 tests, **440 pass, 19 fail**. 12 were real (tool lists and table counts not yet updated for the two new tools and two new tables, the SECURITY DEFINER check, TRUNCATE by the owner, Lahore's billing row in the shared database). 7 were 60-second timeouts on Neon.
- Fixed them, then re-ran the 15 failing files + `billing.test.ts`: **121/125**. The last 2 real ones fixed (`upgrade_plan` is a writer; Lahore sees only its own plan row in the shared database), then the 4 files again: **45/45**.
- `npm run typecheck`: 0 errors. `check-architecture`: **R1 to R7 hold**. CI (`step-20-tests.yml`) runs the full suite on push.
- A member trying `upgrade_plan` is stopped first by the scope check (HTTP 403), before the role check (BL-1).

## Testing in the clients

- **ChatGPT** (custom MCP server, shared-tier company):
  - `chatgpt-free-plan.png`: "What plan is my company on?" → Free, 0 of 300.
  - `chatgpt-upgrade.png`: "Upgrade my company to the Team plan" → ChatGPT asked before running `upgrade_plan`, then a Stripe Checkout link (link fallback).
  - `chatgpt-checkout-done.png`: paid with test card 4242 → the server's thank-you page.
  - `chatgpt.png`: after the webhook → **Team, 0 of 5,000, imports and reports included**.
  - Stripe showed only `checkout.session.created` until the payment was finished; the plan changed only after the payment, as designed.
- **Usage limit reached:** not shown live. Free's cheapest heavy call is 3 units, so reaching 300 by chat needs 100+ calls, and production has no way to pre-fill usage (on purpose). The limit is proven by BL-7 and BL-11.
- **Claude:** `claude.png` still to add.

## Practice

## Reflection

- **What I learned:** billing is a security feature, not just a payment button: the plan may change only from a signed Stripe event, matched to a session my server recorded, once, and never by an older event.
- **What was hard and how I got past it:** the first full run had 19 failures; I split real ones from Neon timeouts, fixed the real ones and re-ran only the failing files until they were green, then saw the live upgrade only change the plan after the payment finished.
- **What I will learn next on my own:** Stripe's customer portal and live-mode checks, and how to prepare a real directory submission from DISTRIBUTION.md.
