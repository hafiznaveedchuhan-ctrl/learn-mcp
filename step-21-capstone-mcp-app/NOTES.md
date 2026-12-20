https://learn-mcp-step-21-staging.hafiznaveedchuhan.workers.dev/mcp

# Stockroom Inventory | Implementation and handover

Staging only. Production has not been authorized. The owner approved the plan with three corrections. The client has yet to validate the needs, rules, extras and price in [CLIENT.md](CLIENT.md).

## Staging status

**December 20, 09:01 PKT.** Selecting the ChatGPT plugin still left the tools unavailable. A serialized catalog inspection exposed missing per-tool OAuth declarations. Staging now advertises scopes for all 23 tools while retaining existing auth and RLS checks. [Deployment evidence](VERIFICATION.md#chatgpt-catalog-update) records the version and tests. The next check is ChatGPT Plugins → Stockroom Inventory Staging → Refresh and inspection of get_stock_levels. The root cause of the host failure remains open.

**ChatGPT first.** Use the [Karachi run sheet](evals/CHATGPT.md) to check stock, pending purchases and dashboard widgets. The December 20 [telemetry review](VERIFICATION.md#chatgpt-follow-up) found ChatGPT discovery and a valid manager grant. Actual ChatGPT invocation, screenshots and all 25 scored results remain pending. Four read-only manager cases can run immediately once the plugin is selectable. The remaining three manager cases need isolated write fixtures and 18 cases need a verified staff identity. Claude web and Desktop testing is deferred. The Lahore diagnostic has stopped.

The [named-account SDK check](VERIFICATION.md#named-staging-accounts-through-the-mcp-sdk) confirmed the Karachi stock and dashboard results, including A100 on hand of 4. The first Lahore browser consent timed out. A retry authorized roza and stopped at the organization check. The diagnostic now requests fresh sign-in with `prompt=login`. Keep these diagnostics separate from host observations.

**Open host issue, December 20.** ChatGPT could not show stock according to the FDE. Both hosts reached discovery over MCP 2026-07-28. A matching host invocation remains unverified. The SDK defaults to legacy initialization, so the new [read-only diagnostic](RELEASE.md#diagnose-an-existing-staging-account) pins the observed protocol. The expanded local suite passed 14/14. See [request IDs and interpretation](VERIFICATION.md#host-integration-investigation-on-2026-12-20). No Worker change was justified by the captured evidence.

On 2026-12-20 D1 confirmed separate ChatGPT and Claude manager grants. After the FDE confirmed roza's company as Karachi Traders, only that tenant received the base seed. A100 had 4 on hand in Karachi and 77 in Lahore. Both had 18 incoming. Use E03 as a manager connectivity check in each host and record the actual tool, visible screen and result. Repeat under the specified staff role for scoring. E24 targets Karachi because PO-900 belongs to Lahore. E16 requires a staff session. Preserve the named companies and use separate fixtures for incompatible approval and rejection tests. [Direct checks across the evaluation cases](VERIFICATION.md#connector-and-fixture-checks-on-2026-12-20) passed in synthetic staging companies. Live host scores, the learner oracle and manager acceptance remain open.

The staging Worker uses its own auth database, private draft namespace and restricted Neon connection. The authenticated integration run checked all 23 tools were advertised and exercised the Black Tea purchase journey. The receipt retry left stock unchanged. Chrome rendered four screens through a test host. See [observed checks and screenshots](VERIFICATION.md#published-staging-checks). This evidence is separate from the 75 pending live client observations.

## Working hypothesis

A weekly review that includes incoming goods could reduce duplicate orders and stockouts. Compare the client's actual review time and shortage frequency before and after a pilot. Simulated estimates are two stockouts and one duplicate purchase over four weeks, with an urgent delivery costing about PKR 2,000. Actual savings are unknown.

**E01** asks what needs reordering after counting approved stock on the way. Use `get_reorder_suggestions` and the stock table. Proposed inventory position equals on-hand units plus unreceived units on approved, open orders. Include equality at the reorder point. Exclude drafts and pending approvals. E02 separately checks physical zero stock. Confirm the business rule in questions 5–7.

## Proposed extras

| Extra and related assumption | Need and simpler alternatives | Cost and fallback |
|---|---|---|
| Resources and starter prompts, A5 | A weekly check with live catalog and structured terms could prevent missed steps. Staff could issue individual queries, but would need to remember the sequence. | Worker and Neon reads. Assume no incremental charge within allowances. Use ordinary supplier and reorder tools when a host lacks prompts or resources. |
| Per-user Durable Objects, A6 | A private draft must survive chats and concurrent edits if confirmed. Chat history lacks shared version checks. Neon is an alternative. One object can serialize edits and rate limits per user. | Estimate 22,000 operations per month for 10 companies, 5 users each and 20 operations per working day across 22 days. Assume included usage and verify duration and storage. Plain tools work without a widget. |

Ask about both needs before retaining them. If either is unsupported, revisit the choice with the owner and identify a genuine replacement to meet the two-extra requirement.

### Other extras omitted under current assumptions

- SSO — No corporate identity requirement identified.
- Enterprise database — No dedicated storage requirement identified.
- Semantic search — Structured catalog fields only. Document Q&A would make retrieval Core.
- KV caching — No measured need for stale catalog reads.
- Skills — A single weekly prompt may suffice.
- Queues — No recurring large imports identified.
- Workflows — Manual dispatch and ordinary order states assumed sufficient.
- Tasks — No long-running report requested.
- Events — No push subscription requested.
- Stripe billing — Direct invoices proposed.
- Directory listing — Direct onboarding proposed.

## Commercial and verification assumptions

Proposed USD 49 monthly per company plus optional USD 149 onboarding. Shared operating estimate is USD 20.95 monthly, including USD 5 Workers, USD 10.60 Neon compute, USD 0.35 storage and USD 5 contingency. See [client proposal](CLIENT.md) for exclusions. No client agreement or spending authorization.

Keep the 25 prompts for claude.ai, Claude Desktop and ChatGPT. Record expected and actual tools, screens and outcomes separately. Paid Claude API evaluation is optional, disabled by default and requires explicit authorization. Skipping it does not block CI or release.

Later, the learner chooses acceptance cases and independently calculates the oracle. Compare both MCP data and visible results. Present mismatches for learner review before changing code. Leave the required reading paragraph, reflection, demo, defence and deployment evidence pending until actually completed.

See [architecture and coverage](ARCHITECTURE.md) and the [full plan](STEP-21-IMPLEMENTATION-PLAN.txt). Discovery simulation supplied by the FDE.


Simulation addendum (supersedes earlier assumptions for development only)

Karachi Traders is a fictional Karachi wholesaler with one stockroom, about 200 SKUs, four staff and one manager. Excel and WhatsApp can disagree. The simulated goal is a weekly review of 20 minutes or less from 45. Use PKR, Asia/Karachi, outstanding approved units only, private versioned drafts expiring after seven inactive days and manager-only approval, correction and line closure. See CLIENT.md for all twelve simulated inputs. No interview, acceptance, measured improvement or sale has occurred.

## Architecture

```mermaid
flowchart TD
  Host[Claude or ChatGPT] --> Worker[Step 21 Worker /mcp]
  Worker --> Auth[Better Auth membership and scopes]
  Auth --> D1[(D1 auth only)]
  Auth --> Tools[Validated tools and references]
  Tools --> Private[Per-user draft Durable Object]
  Tools --> SQL[Scoped transaction via Hyperdrive]
  SQL --> DB[(Neon inventory with forced RLS)]
  Tools --> UI[Stock table, reorder form, order card, dashboard]
  UI --> Host
```

The local implementation exposes 23 tools. A physical count and an inventory position answer different questions. A100 can have four units on the shelf and enough approved units coming to remove it from the reorder list. A receipt moves units from incoming to on hand. Only one receipt with a given delivery reference can be posted per order. A manager confirms the purchase price snapshot before authorization.

## Setup and evidence

Run commands inside this folder. Use npm ci, npm run typecheck, npm run check:architecture, npm run check:security, npm run check:evals, npm test, npm run test:db, npm run test:widgets and npm run build. See [release and onboarding](RELEASE.md) for local secrets, D1 migrations, Neon login, test accounts, deployment and rollback. See [security](SECURITY.md), [observability](OBSERVABILITY.md) and [verification](VERIFICATION.md).

The 25 [evaluation definitions](evals/prompts.json) cover staff and managers. Actual [results](evals/results.md) are pending for all 25 on claude.ai, 25 on Claude Desktop and 25 on ChatGPT. No model run or API spend occurred. Tool-only paths support hosts without prompts, resources or widgets. Host support remains to be measured. No real client sign-off is recorded.

## Three-minute client demo script

- 0:00-0:20. Introduce the fictional Black Tea stockout and Excel versus WhatsApp problem.
- 0:20-0:50. Ask what needs reordering. Point out on-hand units, incoming units, the threshold and the pack adjustment.
- 0:50-1:20. Open the reorder form, save a private draft, resume in a new chat and submit.
- 1:20-1:50. Show staff refusal. Switch to a manager, verify the exact PKR total and confirm.
- 1:50-2:20. Record one partial receipt and retry its delivery reference. Check that the balance moves once.
- 2:20-2:45. Compare remaining units against the dashboard and the Karachi reporting period.
- 2:45-3:00. Present the proposed USD 49 monthly pilot and ask whether it would reduce review time. Do not claim the target was achieved.

Demo recording pending. Separate project defence link pending. For the defence, demonstrate the app in under a minute, trace receive_purchase_order through the code and transaction, explain one isolation test and one change you personally made. Use your own voice and words, up to ten minutes total.

## Learner evidence still needed

Read [Sell the work, not the software](https://agentfactory.panaversity.org/from-skills-to-income/sell-the-work-not-the-software/) and the next three pages. Add your own paragraph naming the first service you would sell, buyer and price per result. Record optional practice answers independently. Add both recording links and actual client evidence before submission.

## Reflection

- What I learned - pending your own words.
- What was hard and how I got past it - pending your own words.
- What I will learn next independently - pending your own words.

