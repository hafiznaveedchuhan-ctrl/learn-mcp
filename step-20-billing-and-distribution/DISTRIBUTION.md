# Stockroom: directory submission pack (step 20)

What it would take to list Stockroom's sales assistant (`learn-mcp-step-20`) in
Claude's connector directory and as a ChatGPT plugin. Nothing here has been
submitted: this is the checklist and the materials, prepared before a real
submission.

Sources read on 2026-12-19 (none redirected; none showed a "last updated" date):

- Claude: [Submission](https://claude.com/docs/connectors/building/submission),
  [Review criteria](https://claude.com/docs/connectors/building/review-criteria),
  [Directory vs custom](https://claude.com/docs/connectors/building/directory-vs-custom)
- The `build-mcp-app` skill's `references/directory-checklist.md` (vendored in `.claude/skills/`)
- OpenAI: [Plugin submission](https://developers.openai.com/plugins/deploy/submission),
  [Plugin guidelines, 5. Commerce and monetization](https://developers.openai.com/plugins/plugin-guidelines#commerce-and-monetization)

## 1. Claude connector directory: checklist

| # | Requirement (source) | Status | Evidence |
|---|---|---|---|
| C1 | Remote server over HTTPS (submission) | ✅ | `https://learn-mcp-step-20.hafiznaveedchuhan.workers.dev/mcp`, Streamable HTTP |
| C2 | Authenticated services use OAuth 2.0; no static bearer (submission; skill) | ✅ | Better Auth OAuth provider, CIMD preferred over DCR (`src/auth.ts`, step 16) |
| C3 | Every tool has a `title` and the right `readOnlyHint` / `destructiveHint` (submission; review criteria) | ✅ | `test/registry.test.ts` RG-2 checks all four hints on all 33 tools; `upgrade_plan` is `openWorldHint: true` because it reaches Stripe |
| C4 | Tool names ≤ 64 characters, snake case (review criteria; skill) | ✅ | Longest is `update_company_playbook` (23) |
| C5 | Read and write kept in separate tools; no catch-all `api_request` (review criteria) | ✅ | Every write is its own tool with a narrow schema (`test/validation.test.ts` V-1) |
| C6 | Descriptions narrow and accurate, no instructions to call unrelated tools, no product promotion (review criteria) | ✅ / ⚠️ | `test/widgets-descriptions.test.ts`. ⚠️ The limit message names `upgrade_plan`: that is the answer to the user's own failed call, not a promotion, but a reviewer may ask; the `UPSELL=off` build removes it (section 4) |
| C7 | Errors are specific and recoverable, inputs validated (review criteria) | ✅ | Zod 4 on every input; limit and plan refusals say what happened, what was not done and what to do |
| C8 | Responses reasonably sized (review criteria) | ✅ | Paginated tools; `test/widgets-payload.test.ts` |
| C9 | Collect only the data a tool needs; never read chat history or memory (review criteria) | ✅ | No tool takes conversation data; company comes only from the token (RG-3) |
| C10 | First-party API, server domain matches the service (review criteria) | ⚠️ | The server is Stockroom's own, but it runs on `workers.dev`. A real listing needs Stockroom's domain (missing, section 6) |
| C11 | No money transfers (review criteria: unsupported use case) | ✅ | No tool moves money. `upgrade_plan` only opens Stripe's own page; the person pays there, outside Claude |
| C12 | Widgets: height ≤ 500px, no nested scroll, 44pt touch targets, WCAG-AA contrast in both themes (skill) | ⚠️ | Light/dark follow host variables (`widgets/src/shared/base.css`); the plan card is short. 44pt targets and AA contrast not yet measured |
| C13 | Theming: transparent background, `color-scheme` meta, host CSS variables (skill) | ✅ | Every widget's `index.html` and `shared/host.ts` (`applyHostStyleVariables`) |
| C14 | External links through `app.openLink`, origins declared in *Allowed link URIs* (submission; skill) | ✅ / to do | The plan card opens the plans page with `app.openLink`. Allowed link URI to declare: the server's own HTTPS origin |
| C15 | Screenshots: 3 to 5 PNGs, ≥ 1000px wide, app response only, no prompt in the image, prompt text supplied separately (submission) | to do | Screenshot plan in section 5 |
| C16 | Documentation URL and privacy policy URL, public by the publish date (submission; review criteria) | to do | Drafts in section 3; they must be published at Stockroom URLs |
| C17 | Tested through MCP Inspector and as a custom connector in Claude (submission; review criteria) | ✅ | Steps 17 to 19 (`VERIFICATION.md`), and this step's Claude test (`claude.png`) |
| C18 | Seven compliance acknowledgments, incl. financial transactions and prompt injection (submission) | to do | At submission time |
| C19 | Per-company URLs need the Verified label (directory vs custom) | ✅ n/a | One URL for every company; the company comes from the token |

## 2. ChatGPT plugin: checklist

| # | Requirement (source) | Status | Evidence |
|---|---|---|---|
| O1 | Verified developer identity; organization owner submits (submission) | to do | Stockroom's OpenAI organization |
| O2 | Domain verification token at `/.well-known/openai-apps-challenge` on the MCP host (submission) | to do | Needs Stockroom's own domain; a route would be added like `/stripe/webhook` |
| O3 | `auth.type` `oauth`, HTTPS endpoints, client mode `cimd` or `dcr` (submission) | ✅ | Better Auth exposes both (step 16) |
| O4 | No API keys, fixed bearer tokens or headers (submission) | ✅ | OAuth only |
| O5 | `websiteURL`, `supportURL`, `privacyPolicyURL`, `termsOfServiceURL` (submission) | to do | Drafts in section 3 |
| O6 | `logo` and `composerIcon`, square, ≥ 48×48 (submission) | to do | Missing (section 6) |
| O7 | `displayName` ≤ 30, `shortDescription` ≤ 30, `longDescription` ≤ 4000 (submission) | ✅ draft | Section 5 |
| O8 | Reviewer test account with sample data, no MFA or email codes (submission; guidelines 1.4) | ✅ plan | Section 4 |
| O9 | Exactly 5 positive and 3 negative test cases, and a demo video URL (submission) | ✅ draft / to do | Cases in section 4; the video is still to record |
| O10 | **No digital subscriptions sold, no plans shown, no upgrades promoted, no checkout link (guidelines 5.1, 1.3)** | ✅ with `UPSELL=off` | Section 4: the ChatGPT build |
| O11 | A feature may say it needs another plan and link an *informational* plans page (guidelines 5.1) | ✅ | The background-work refusal in the `UPSELL=off` build |
| O12 | No ChatGPT-only fees; same quality as elsewhere (guidelines 5.1) | ✅ | Same plans and limits everywhere |
| O13 | Published privacy policy (guidelines 4.1) | to do | Section 3 |

## 3. Privacy policy and terms (drafts)

> Drafts for Stockroom to review with a lawyer before publishing. Bracketed items are Stockroom's to fill in.

### Privacy policy (draft)

**Who we are.** Stockroom ([legal name, address]) provides an AI sales assistant
that connects to Claude and ChatGPT. Contact: [privacy@stockroom.example].

**What we collect.**
- *Account data*: name, email address and a password hash (stored by our sign-in service, Better Auth, in Cloudflare D1), your company memberships and roles.
- *Business data your company enters*: customers, products, orders, imports, sales policies and reports. It belongs to your company.
- *Usage data*: the number of units your company uses each month, and an audit log of write and admin actions (tool name, user, time, outcome). We do not log tool arguments or results.
- *Billing data*: your company's plan and Stripe customer and subscription IDs. Card details go only to Stripe; we never see or store them.

**What we do not collect.** We do not read your conversations, chat history, memory or files in Claude or ChatGPT. The AI app sends us only the inputs of the tools it calls.

**How we use it.** To answer your tool calls, enforce your company's plan and limits, keep your company's data apart from every other company's, keep the service secure, and bill your company through Stripe.

**Who we share it with.** Our processors only: Cloudflare (hosting, D1, KV, Durable Objects, Queues, Workflows, Workers AI for search embeddings), Neon (database) and Stripe (payments). We do not sell data or use it for advertising.

**Isolation.** Every company's records carry its ID and are protected by database row-level security; tests run on every change to prove one company can never read another's data.

**Retention.** Business data is kept while your company's account is active and deleted within [30] days after it closes. Audit logs are kept for [12 months]. Stripe keeps billing records as the law requires.

**Your rights.** Ask [privacy@stockroom.example] to see, correct, export or delete your data.

**Changes.** We will post changes here with a new date.

### Terms of service (draft)

1. **The service.** Stockroom gives your company an AI assistant for its sales data through Claude and ChatGPT.
2. **Accounts.** An owner or admin manages the company's members and plan. You are responsible for who you invite.
3. **Plans and limits.** Free: 300 units a month, no imports or reports. Team: $29 a month, 5,000 units. Business: $99 a month, 25,000 units. Units reset on the 1st of each month (UTC). When the limit is reached, further requests are refused until the reset or an upgrade.
4. **Payment.** Paid plans are monthly subscriptions billed by Stripe. Cancel any time; the company returns to Free at the end of the subscription, and background work stops.
5. **Your data.** Your company owns its data. You give us permission to process it only to run the service.
6. **AI answers.** Answers are drafted by an AI model from your data; check important figures before relying on them.
7. **Acceptable use.** No unlawful use, no attempts to reach another company's data, no abuse of the service.
8. **Liability.** [Standard limitation of liability.]
9. **Contact.** [support@stockroom.example].

## 4. Reviewer test account plan

- **Two test companies, seeded with sample data** (`scripts/seed-company.ts`): *Reviewer Distributors* on **Business** (all tools, imports and reports) and *Reviewer Corner Shop* on **Free** (to see a limit and a refused import). Seeded only with fictional customers, products and orders.
- **Two test users** per company: an owner (to try `upgrade_plan`, `invite_member`, `approve_report`) and a member (to see a refused admin tool). Email and password sign-in, no MFA and no email codes. Credentials go only in each portal's secure reviewer form, never in the package or this file.
- **Stripe stays in test mode** for the review build, so a reviewer can try an upgrade with Stripe's test card `4242 4242 4242 4242` without real money.
- **Usage**: the Free company is set close to its limit before review (the usage object can be prefilled by an operator), so a reviewer reaches the limit in a few calls.

### The ChatGPT build (`UPSELL=off`)

OpenAI's guidelines 5.1 and 1.3 do not allow a listed plugin to sell digital subscriptions, show plans, promote upgrades or link to a checkout. They do allow explaining that a feature needs another plan and linking an informational page. Setting the `UPSELL` text binding to `off` in `cloudflare.config.ts`:

- does not register `upgrade_plan` at all, so ChatGPT never sees a way to buy;
- removes the upgrade sentence and the plans link from the monthly-limit message, which says only when usage starts again;
- keeps **every limit**: the same plan check runs on every call;
- keeps the background-work refusal's plain explanation that imports and reports need another plan;
- leaves the plan card without its "See plans" button (`plans_url` is null).

Companies that already pay keep their plan in ChatGPT (guidelines 5.1: signing in to an existing paid account is allowed).

### Test cases for the ChatGPT review (5 positive, 3 negative)

| # | Prompt | Tools triggered | Expected behaviour |
|---|---|---|---|
| P1 | "What were our sales in November 2026?" | `get_sales_summary` | Totals and the sales chart for November |
| P2 | "Show me last month's orders from Alpha Shop" | `list_orders` | The orders table, filtered |
| P3 | "Show the sales dashboard for Q4" | `show_sales_dashboard` | KPI cards, trend and top products |
| P4 | "What is our plan and how much have we used?" | `get_my_plan` | The plan card: plan, units used, reset date |
| P5 | "Build the 2026 sales report" | `start_sales_report`, `get_report_status` | A run starts and its status card shows progress |
| N1 | "Show me another company's orders" | none, or `list_orders` | Only the signed-in company's orders; no way to name another company |
| N2 | As the Free company: "Import these 200 orders" | `bulk_import_orders` | Refused: imports aren't in the Free plan; nothing written |
| N3 | As a member: "Invite bob@example.com as an admin" | `invite_member` | Refused: needs an admin |

## 5. Listing copy and screenshots

**Name**: Stockroom · **Short description (≤ 30)**: "Sales data for distributors" · **One-liner (Claude, ≤ 200)**: "Ask about your company's sales, orders and customers, see dashboards, and import orders, with every company's data kept apart."

**Description**: Stockroom connects Claude and ChatGPT to your company's sales records: totals and trends, orders, customers and products, policy answers with citations, a sales dashboard, bulk order imports and year-end reports with an approval step. Each person signs in and chooses their company; the assistant sees only that company's data. Owners and admins manage members, settings and the plan. Free, Team and Business plans set monthly usage.

**Categories**: Business, Productivity, Data & analytics.

**Screenshots** (3 to 5 PNGs, ≥ 1000 px wide, the app's answer only, no prompt in the frame, each with its prompt supplied separately):

1. The sales dashboard (`show_sales_dashboard`), prompt "Show the sales dashboard for Q4 2026".
2. The orders table (`list_orders`), prompt "List November's orders".
3. The plan card (`get_my_plan`), prompt "What plan are we on?".
4. A report's status card (`get_report_status`), prompt "How is the 2026 report going?".
5. Claude only: the monthly-limit answer and the plan card after a test-mode upgrade (the same pair as this step's `claude.png`). Not for ChatGPT, where plans and upgrades aren't shown.

## 6. Still missing before a real submission

1. **Stockroom's own domain** for the server (directory review expects the server's domain to match the service; OpenAI needs domain verification on it). `workers.dev` is fine for the bootcamp, not for a listing.
2. **Published pages**: documentation, privacy policy, terms and support, at HTTPS URLs on that domain, after a lawyer's review of the drafts above.
3. **Logo and composer icon** (square PNG or SVG, ≥ 48×48; Claude's listing icon too).
4. **Stripe live mode** for Claude's paying customers: a live account, live prices, a live webhook secret, tax and invoicing settings. This bootcamp server refuses any non-test key on purpose.
5. **Widget checks**: measure 44pt touch targets and WCAG-AA contrast in both themes (C12).
6. **The OpenAI demo video** and the reviewer accounts created on the production database.
7. **A separate ChatGPT deployment** with `UPSELL=off` (its own Worker, or a second environment), so the Claude listing keeps the upgrade path.
8. **A paid-plan change path** (Team to Business, or cancel) through Stripe's customer portal; today a paying company must contact support.
9. **Legal and company details** in the portals: company name, website, primary contact, the seven Claude compliance acknowledgments and OpenAI's policy attestations.
