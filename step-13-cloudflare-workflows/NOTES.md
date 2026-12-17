https://learn-mcp-step-13.hafiznaveedchuhan.workers.dev/mcp

# Step 13 notes: Cloudflare Workflows (durable year-end sales reports)

Live server: https://learn-mcp-step-13.hafiznaveedchuhan.workers.dev/mcp
Route: On my own
Hours: in class 0 · at home 9:40 · total 9:40   (2026-12-16 to 2026-12-17, finished 9:40 AM PKT)

## What I built and how to run it

Stockroom's admins want a year-end sales report they can trust and sign off. Reading a year of orders, adding them up and waiting days for a manager's approval can't happen inside one tool call. So the report is now a **Cloudflare Workflow**: a durable job of named steps that survives retries, restarts and redeploys, and can sleep for days while it waits for an approval.

- **`start_sales_report`** (any member, rate-limited, refuses a future year). It records the run in Neon (`sales_reports`, stage `reading`), THEN starts one `SalesReportWorkflow` instance with the same id, and answers at once with a `run_id`.
- **`SalesReportWorkflow`** (`src/report-workflow.ts`), in the same Worker that serves `/mcp`. Its steps:
  1. `record run`, an idempotent insert;
  2. `read page 1…N`: 50 orders per page, keyset by `order_id`; each step returns only small sums in whole cents, never rows;
  3. `compute totals`: pure math, the same on every replay;
  4. `save report`: stage `awaiting_approval`;
  5. `step.waitForEvent("approval")` for up to 7 days; on timeout, `mark expired`;
  6. `check authority`: re-checks, in D1 and at that moment, that the approver is still an admin, the starter still a member, and the event's company equals the run's;
  7. `publish`, or `mark refused`.
- **`get_report_status`** (read-only). It shows the stage from Neon (the source of truth), the Workflow's own status, the report once built, and a reason when refused or expired. An errored run shows a fixed sentence, never the engine's error text.
- **`approve_report`** (admins only, 403 for members). It only accepts a run in `awaiting_approval`, and sends the `report-approval` event with the approver and the company taken from the verified token.
- **Migration 0015:** `sales_reports`, with forced row-level security. The connector may SELECT, INSERT and UPDATE, never DELETE or TRUNCATE.

Run it (from `step-13-cloudflare-workflows/`): `npm install`, `npm run typecheck`, `npm test`, `npm run dev`, `npm run deploy`. The Workflow is declared in `cloudflare.config.ts` (`exports.workflow()` plus the `SALES_REPORT` binding) and exported from `src/index.ts`.

**Watching runs live:**
- `npx cf workflows instances list --workflow-name learn-mcp-step-13-sales-report` lists every run and its status (`running`, `waiting`, `complete`, `errored`);
- `npx cf workflows instances get <run_id> --workflow-name learn-mcp-step-13-sales-report` shows one run's status and step logs.

### Resources (none shared with earlier steps)
| Resource | Name |
|---|---|
| Worker | `learn-mcp-step-13` |
| Workflow | `learn-mcp-step-13-sales-report` (class `SalesReportWorkflow`) |
| Queues | `learn-mcp-step-13-order-imports` and `...-dlq` (step 12's imports, kept) |
| D1 (auth) | `learn-mcp-step-13-auth` |
| KV (settings) | `learn-mcp-step-13-settings` |
| Hyperdrive | `learn-mcp-step-13-shared`, `learn-mcp-step-13-enterprise` (query caching off) |
| Neon branch | `step-13` (from `step-12`), migration 0015 on `neondb` and `stockroom_enterprise` |

## My decisions

- **The row is written BEFORE the Workflow starts.** `get_report_status` can find a run from its first moment. If `create()` fails, the row is marked refused and the tool says nothing was started.
- **One id everywhere.** The run id in Neon is the Workflow instance id, so the tools, the database and `cf workflows instances list` all talk about the same thing.
- **Neon is the truth for the stage; the Workflow status is extra.** A stage only moves forward, and every UPDATE names the stage it moves FROM. So a replayed step matches no row and changes nothing.
- **Small step results.** A step's result is saved by Cloudflare (max 1 MiB). Each page returns sums by month, product and customer in integer CENTS plus the next cursor, never raw rows, so the limit can't be hit and adding pages never drifts.
- **Keyset paging by order.** A page is chosen by order id (`LIMIT 50` orders in a subquery), so a replay reads exactly the same orders, and an order's lines are never split across pages.
- **Authority is checked at PUBLISH time, not at approve time.** An approval can sit in the run for days. Right before publishing, the Workflow re-checks the approver (still admin?), the starter (still a member?) and the event's company. If any fails, the report is `refused` with a reason and nothing is published.
- **One thing I changed from Claude's plan:** I asked Claude to run every command that holds no password: the Neon branch, D1, KV, queues, migrations, deploy, seed, embed, and even the final commit and tag. I kept only the password steps: pasting the owner string into `.env.step-13` and creating the two Hyperdrive configs. No secret ever entered the chat.

## Tenant isolation and authority at run time

- **Tenant isolation:** another company's run id gets "No report run … in your company", the same answer as an unknown id, on both `get_report_status` and `approve_report`. No event is sent (`test/tenancy/report-authority.test.ts` T-1, both directions).
- **Wrong company in the approval:** an event whose payload names another company is refused, not published (T-2).
- **Approver demoted between approving and publishing:** the approver calls the real `approve_report` (accepted, they are still admin). Then they are demoted before the Workflow publishes. The report ends `refused`, "the person who approved it is no longer an admin of the company", and is never published (R-1). To make the window deterministic, the test fails the `check authority` step once and leaves its normal 10-second retry delay on.
- **Starter removed:** the starter is removed with `remove_member` before approval. The report is refused, "no longer a member" (R-2). An enterprise company's run row is only in its own database (R-2).
- **Every Workflow step** runs inside `forTenant()` for the envelope's company, under row-level security. `asStarter()` re-checks the starter in D1 before each data step.

## How the retry and replay were tested

- **W-2:** the test plugin's `mockStepError` fails `read page 1` once. The step is retried and the run still publishes, with the same totals.
- **W-3:** `forceEventTimeout` on `approval` ends the run as `expired`, and a late `approve_report` is refused.
- **W-4:** every write the steps make (insert, pages read, save, end, publish) is replayed against a published run, also with stale arguments. Each changes 0 rows. The page sums are the same in any order.
- **W-5:** a step that always fails makes the instance `errored`. `get_report_status` shows "a step kept failing after its retries", and the mocked error text never appears.

## Tests

- Full suite (`npm test`, in the Workers runtime against the Neon test branch): **47 test files, 321 tests, all passed** (1,351 s). `npm run typecheck`: exit 0.
- New in step 13 (15 tests):
  - `test/report-workflow.test.ts`: W-1 to W-5. W-1 runs start → `awaiting_approval` → approve → `published` through the real tools, and checks the totals against a summary worked out by hand from the fixture;
  - `test/report-tools.test.ts`: a member gets 403, a run still reading or already published can't be approved, a future year is refused, the rate limit, the annotations;
  - `test/tenancy/report-authority.test.ts`: T-1 (both directions), T-2, R-1, R-2.
- Updated: the tool lists (26 tools, 12 writers), the admin-only list (E-2), and the readable-table counts (13). The fixture adds one published report per company.

## Client support (live)

Both demo companies have the same seeded data (100 orders from 2025-12 to 2026-11), so the 2026 report is the same: **91 orders, revenue 1,151,700, 2 pages read**.

- **Claude** (Ben, enterprise tier, `stockroom_enterprise`): run `a4e54769…`. Claude started the report, polled `get_report_status` to `awaiting_approval`, approved it with `approve_report` (I had confirmed in the prompt) and polled until **published**. See `claude.png` (published) and `claude-1-started.png` (the tool calls).
- **ChatGPT** (Rosa, shared tier, `neondb`): run `43751f08…`. It showed the totals, the top product (Cooking Oil 5L) and the top customer (Quetta Wholesale), then asked my permission for `approve_report`. After Allow, the run was **published**. See `chatgpt.png`, `chatgpt-1-allow-approve.png` and `chatgpt-2-awaiting-approval.png`.
- Checked afterwards:
  - in Neon, both rows are `published` with `approved_by` set;
  - `cf workflows instances list` shows both instances `complete`.

## Honest notes and gaps

- In Claude, the final answer said it couldn't show the monthly breakdown and top 10. The report is in the tool's structured result (ChatGPT showed the top product and customer from it), but the tool's text summary only gives orders and revenue. A next step would add the top 3 products and customers to the text.
- The test log shows "uncaught" Workflow errors from miniflare. They come from the tests that cause errors on purpose (the forced timeout, a mocked step error, planted rows with no instance), and all tests pass.
- `compatibilityDate` stays 2026-12-04: the test runtime rejects later dates.
- Migration 0015 was also applied to the shared dev branch (`step-08-dev`). It only adds a table.
- The work-checker's live check may report 403. Cloudflare blocks Python's user agent; `curl` gets the correct 401.

## The four questions

1. **What does this step do, in two sentences?**
   It builds a year-end sales report as a Cloudflare Workflow: named, retried steps read the year's orders page by page, save the totals, and then the run sleeps until a company admin approves it. Right before publishing it re-checks everyone's rights, so a demoted approver or a removed starter means the report is refused, not published.
2. **One design decision I made, and why.**
   Every stage change names the stage it moves FROM (`WHERE stage = 'reading'`, `WHERE stage = 'awaiting_approval'`). A Workflow step can run twice, after a retry or a replay. With these guards the second run matches no row, so a report can't be saved twice or published twice. W-4 replays every write and sees 0 rows changed.
3. **One thing Claude proposed that I changed, and why.**
   Claude's handoff had me copying the test secret files and creating resources by hand. I let Claude run every command without a password and kept only the two password steps for myself. In the live demo I checked Neon and the Workflow list myself, instead of trusting a screenshot that stopped at "awaiting approval".
4. **Where does the company identity come from, and which test proves isolation holds?**
   From the verified OAuth token. `start_sales_report` copies `orgId`, `userId` and `requestId` into the Workflow's params. Every step re-checks the starter in D1 and writes only inside `forTenant()` for that company, and the approval's company must equal the run's. Proof: `test/tenancy/report-authority.test.ts`:
   - T-1: another company's run is "not found";
   - T-2: the wrong company in the approval is refused;
   - R-1: a demoted approver means refused;
   - R-2: a removed starter means refused, and the row stays in its own database.

## Practice

Practice: 1 C, 2 B, 3 A, 4 D, 5 B, 6 B, 7 A, 8 C, 9 D, 10 C, 11 C, 12 A, 13 D, 14 B, 15 D   (15/15 against the key)

| # | Question (short) | Answer |
|---|---|---|
| 1 | Redeploy between two steps: what happens on resume? | **C**: the finished step isn't rerun; its saved result is used |
| 2 | An email sent outside `step.do` arrives several times | **B**: code outside steps reruns on replay; put the send in a named step |
| 3 | `start_sales_report` times out waiting for the run | **A**: start the instance, return the run ID at once, check with a status tool |
| 4 | Publish must wait two days for approval | **D**: `step.waitForEvent`, sent by `approve_report` |
| 5 | A retried write left two partial copies | **B**: make the step idempotent (keyed by the run ID) |
| 6 | Another company's guessed run ID returns the report | **B**: check the run's tenant matches the caller's company |
| 7 | The same 8-line copy prompt is typed every step | **A**: a command or skill in `.claude/` that takes the step number |
| 8 | Agree on the approach before any file changes | **C**: Plan mode, review the plan, then switch to an editing mode |
| 9 | The status tool returns all raw saved state | **D**: status, current step, and the finished report when done |
| 10 | A run fails at step 3 after its retries | **C**: the failed step, a plain reason and what to do next |
| 11 | Retry an outside API in an hour, nothing else to do | **C**: `step.sleep` for an hour (no CPU while paused) |
| 12 | The approver was removed before publish | **A**: re-check membership and role just before publishing; stop if gone |
| 13 | How `approve_report` resumes a waiting run | **D**: check the caller may approve, then send that run the event |
| 14 | Steps named with `Date.now()` rerun after a restart | **B**: results are matched by step name; a changing name never matches |
| 15 | A step returns 60 MB of raw rows | **D**: write the rows to Neon and return a small reference |

In my own server, 1, 2, 5, 12, 14 and 15 are exactly why the steps have fixed names, pure code between steps, guarded UPDATEs, a re-check before publish, and tiny page sums instead of rows.

## Reflection

- **What I learned:** A Workflow is not a long function. It is a list of saved steps that can be replayed at any time, so code between steps must be pure, and every step must be safe to run twice. The pause in `waitForEvent` costs nothing, but the world changes while it sleeps, so rights must be re-checked when the run wakes, not when it started.
- **What was hard, and how I got past it:** Testing "the approver is demoted between approving and publishing" needs the demotion to land in a tiny window. Making the `check authority` step fail once, with its normal 10-second retry delay, gave a fixed window, so the test is deterministic rather than racy. In the live demo, ChatGPT's screenshot stopped at the permission prompt, so I checked Neon to prove the report was really published.
- **What I will learn next on my own:** MCP Tasks (step 14): exposing this same Workflow as a long-running task the client can track, instead of the model polling `get_report_status`.
