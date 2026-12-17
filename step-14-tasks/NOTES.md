https://learn-mcp-step-14.hafiznaveedchuhan.workers.dev/mcp

# Step 14 notes: Tasks (long-running sales reports as MCP tasks)

Live server: https://learn-mcp-step-14.hafiznaveedchuhan.workers.dev/mcp
Route: On my own
Hours: in class 0 · at home 3:00 · total 3:00   (2026-12-17, 9:45 AM to about 12:45 PM PKT, research and plan included)

## What I built and how to run it

In step 13 the year-end report became a durable Cloudflare Workflow, but the model still had to poll `get_report_status` and guess when to stop. Stockroom's admins now want reports over any range of months, and a client that can **track** the job itself. So in step 14 the same Workflow is exposed through the **MCP Tasks extension** (`io.modelcontextprotocol/tasks`, spec 2026-07-28). The client gets a task handle at once and checks it with `tasks/get`. The client can also answer a question the task asks (`tasks/update`) or stop it (`tasks/cancel`).

- **`generate_sales_report`** (new, any member, rate-limited). It takes `from_month` and `to_month` (YYYY-MM, at most 36 months, never in the future) and an optional `confirm_large_report`.
  - A client that declares the Tasks extension gets a **task** at once: `resultType: "task"`, `taskId` (= the Workflow run id), `status: working`, `pollIntervalMs: 5000`, `ttlMs` of 7 days.
  - A client without Tasks gets a plain answer with the `run_id` and is told to use `get_report_status`.
  - Over 12 months, the report asks first. A Tasks client with elicitation sees the task go to `input_required` with a one-question form. Everywhere else, the tool refuses until it is called again with `confirm_large_report: true`, and nothing is started before that.
- **`tasks/get`** maps the Neon row plus the Workflow's status to a task status:
  - `working`, with a real progress line from the steps ("Counted 100 orders (3 page(s))", "Reading orders: page 2 of 3");
  - `input_required`, with the confirmation form under the key `confirm-<runId>`;
  - `completed` as soon as the report is SAVED, with the report as the task's result (top 3 products and customers in the text, the full report in `structuredContent`); publishing still waits for `approve_report`;
  - `cancelled`, with the reason (user cancelled, declined, nobody confirmed in 1 day, the starter was removed);
  - `failed`, with a fixed sentence, never the engine's own error text.
- **`tasks/update`** sends the confirmation answer to the Workflow as an event (`report-confirmation`). **`tasks/cancel`** terminates the Workflow run first, then marks the row `cancelled`.
- **The Workflow** (`src/report-workflow.ts`) gained four step-14 steps:
  1. `estimate size`, which counts the orders before any page is read;
  2. `await confirmation` plus `step.waitForEvent("confirmation", 1 day)`, only for a report over 12 months that wasn't preconfirmed;
  3. `check confirmation`, which re-checks the answer's company and user in D1 at that moment;
  4. `resume`, or `mark cancelled` / `mark unconfirmed`.

  Every page step now writes its progress line.
- **`get_report_status`** now shows the months, the estimate, the progress line and the top products and customers in its text. It also opens a new **TaskStatus widget** (`ui://stockroom/task-status.html`), which `generate_sales_report` opens too.
- **`start_sales_report`, `get_report_status` and `approve_report` stay** as the fallback for clients without Tasks. `start_sales_report` now runs the same Workflow for months 01 to 12 of one year.
- **Migration 0016:** `period_start` and `period_end` (NOT NULL, at most 36 months, old rows backfilled), `estimated_orders`, `status_message`, `updated_at`, and two new stages, `awaiting_confirmation` and `cancelled`. No change to the row-level security policies or the grants.

Run it (from `step-14-tasks/`): `npm install`, `npm run typecheck`, `npm test`, `npm run dev`, `npm run deploy`. Watch runs live with `npx cf workflows instances list --workflow-name learn-mcp-step-14-sales-report` and `npx cf workflows instances get <run_id> --workflow-name learn-mcp-step-14-sales-report`.

### Resources (none shared with earlier steps)
| Resource | Name |
|---|---|
| Worker | `learn-mcp-step-14` |
| Workflow | `learn-mcp-step-14-sales-report` (class `SalesReportWorkflow`, binding `SALES_REPORT`) |
| Queues | `learn-mcp-step-14-order-imports` and `...-dlq` |
| D1 (auth) | `learn-mcp-step-14-auth` |
| KV (settings) | a new namespace for step 14 |
| Hyperdrive | one shared and one enterprise config for step 14 (query caching off) |
| Neon branch | `step-14` (from `step-13`), migration 0016 on `neondb` and `stockroom_enterprise` |

## My decisions

1. **A NEW tool, not a changed one.** I added `generate_sales_report` for month ranges and kept step 13's three tools exactly as the fallback. A client that doesn't know Tasks (ChatGPT today) still has a complete path, and nothing that worked in step 13 broke.
2. **The task id IS the Workflow run id, and the row is written first.** The tool records the run in Neon, then starts the Workflow, then answers. So `tasks/get` finds the task from its very first moment. `get_report_status` and `cf workflows instances list` also see the same id.
3. **No task state in memory.** `tasks/get` derives the status every time from Neon (the source of truth) plus the Workflow's own status. Any copy of the Worker gives the same answer (practice question 6).
4. **"Completed" means the report is saved, not published.** A Tasks client wants the finished report. Publishing is a separate, admin-only decision that may come days later. So the task completes at `awaiting_approval`, and its result says publishing still waits for `approve_report`.
5. **Cancel stops the WORK.** `tasks/cancel` calls `terminate()` on the Workflow instance first, then marks the row. A task that only changes its label would still publish an hour later (practice question 4). A finished task can't be cancelled (-32602 "already finished").
6. **A large report asks before it spends.** Over 12 months, a Tasks client with elicitation gets `input_required` with a form. Any other client gets "call again with `confirm_large_report: true`", and nothing starts first. The confirmation waits at most 1 day, then the run is cancelled with a clear reason.
7. **Who may do what with a task.** The starter may get, answer and cancel it. A company admin may get and cancel it (for example a stuck one), but never answer the starter's question. Everyone else, including another company, gets the same "Task not found" as an unknown id.
8. **A small hand-written Tasks layer, the standard way.** SDK `@modelcontextprotocol/server` 2.4.0 has no server module for the Tasks extension, and `@modelcontextprotocol/ext-tasks` 0.2.3 is client-only. So `src/tasks.ts` (one file, the only place that knows Tasks) declares the extension capability and registers `tasks/get`, `tasks/update` and `tasks/cancel` with the SDK's own `setRequestHandler`. The same pattern is used by the SDK's Skills extension. `ext-tasks` is a devDependency used only in the tests, to check my answers against its official Zod schemas (`CreateTaskResultV2Schema`, `GetTaskResultV2Schema`). No `window.openai` or other client-only API.
9. **What I changed from Claude's first try.**
   - Claude's first fix for a failing test made the task show `input_required` only when the Workflow reported `waiting`. The rerun showed the local engine never reports `waiting` there, and the Cloudflare docs say an event sent before `waitForEvent` is buffered. So the gate was wrong, and it was removed: a fix must be proven, not assumed.
   - After the demo we didn't trust the chat text alone. The Workflow's own step list (`cf workflows instances get`) showed that both clients used the `confirm_large_report` path, not the task form, and that is what these notes report.
10. **`compatibilityDate` stays 2026-12-04:** the test runtime rejects later dates (same as step 13).

## Tenant isolation and authority at run time

- **Another company's task is "Task not found".** `tasks/get`, `tasks/update` and `tasks/cancel` with another company's task id give exactly the same JSON-RPC error as an unknown id: `{code: -32602, message: "Task not found"}`. Nothing is sent to the Workflow, and the other company's run keeps waiting, untouched (`test/tenancy/task-isolation.test.ts` T-1, Karachi → Lahore and Lahore → Karachi).
- **Inside one company:** a teammate who didn't start the task gets "Task not found" for get, update and cancel. An admin can read and cancel it but not answer it (T-2).
- **Authority while waiting in `input_required`:** the starter is REMOVED while the task waits for confirmation, then a confirmation arrives. The `check confirmation` step re-checks in D1 at that moment and finds the starter is no longer a member. The task ends **cancelled** ("the person who started it was removed from the company while it waited for confirmation"), and no page is read (R-1). The removed user's own calls are refused at sign-in with 403, before any task code runs (R-2).
- **The company and user always come from the verified token**, never from the task id or the arguments. The confirmation event carries the `orgId` and `userId` from the token, and the Workflow checks they equal the run's own envelope.
- **Row-level security is unchanged:** every step still runs inside `forTenant()` for the envelope's company. Live, Ben's run is only in `stockroom_enterprise` and Rosa's only in `neondb`.
- Details are in `TENANCY.md`, section "Step 14: tasks, cancellation and authority while waiting".

## Bugs the tests found (and how I fixed them)

1. **`tasks/update` never saw the answer.** The first run said `Invalid params for tasks/update: inputResponses: ... received undefined`. The SDK treats `inputResponses` (and `requestState`) as the multi-round-trip retry fields. It lifts them out of EVERY request's params into `ctx.mcpReq.inputResponses`, keeping only bare answers. Fix: the handler validates only `taskId` in params and reads the answer from `ctx.mcpReq.inputResponses`. Without the test, a real user's "confirm" would have been refused.
2. **Cancel during a step's last moment.** The row says `awaiting_confirmation` a moment before the step that wrote it has closed its database connection. In the local test engine, `terminate()` aborts the engine together with that socket, and pg threw an uncaught "Connection terminated unexpectedly". In production a terminated run can't harm the caller, so this is a test-runtime artefact. The test waits 3 seconds, with a comment saying why.
3. **Old tests that knew step 13's shape.**
   - W-4's replay now uses the 6-parameter insert, and it also replays the five new step-14 writes (estimate, await confirmation, resume, progress, cancel) on a published run: each changes 0 rows.
   - The widget test now expects the two report tools to open the TaskStatus widget.
   - Two status checks now accept "running" or "waiting", because the local engine shows `waitForEvent` either way. What matters is that it is NOT "terminated".

## Tests

- **Full suite** (`npm test`, in the Workers runtime against the Neon test branch): **50 test files, 357 tests**. The last full run had 356 passed and 1 failed (the widget-link list above). After the fix that file passed 3/3 on its own. `npm run typecheck`: exit 0.
- **New in step 14:**
  - `test/task-state.test.ts` (24 tests, pure): month math, the stage + Workflow status → task status table, the form question, the progress line.
  - `test/report-tasks.test.ts` (TK-1 to TK-8, over real MCP with real tokens):
    - TK-1: task handle at once, valid against the official schema;
    - TK-2: plain run_id without Tasks;
    - TK-3: working → completed with the report;
    - TK-4: cancel terminates the run;
    - TK-5: confirm builds, decline cancels;
    - TK-6: no answer in 1 day cancels;
    - TK-7: a finished task can't be cancelled;
    - TK-8: without elicitation, `confirm_large_report` is needed first.
  - `test/tenancy/task-isolation.test.ts`: T-1 (both directions), T-2, R-1 and R-2.
- **Updated:** tool lists (27 tools, 13 writers), the report helpers (v2 params, period columns), the fixtures, W-4 and the widget test.

## Client support (live, 2026-12-17)

**Client matrix** (https://modelcontextprotocol.io/extensions/client-matrix, checked 2026-12-17): the Tasks cell is **blank for Claude (web, Desktop, Code) and for ChatGPT**; only Microsoft Agent Framework shows "Partial". So for both clients I relied on the fallback the step asks for, and it worked end to end.

Both demo companies have the same seeded data (100 orders, 2025-12 to 2026-11). So the 18-month report 2025-06 to 2026-11 is the same for both: **100 orders, revenue 1,264,920, 3 pages read**. Top product Cooking Oil 5L (283,800); top customer Ayesha General Store (200,640). June to November 2025 have no orders in the seed, so the month table starts at 2025-12.

- **Claude** (Ben, enterprise tier, `stockroom_enterprise`), run `46ee53db…`:
  - Claude read the tool description and asked me itself, in its own question box: "The Stockroom report covers 18 months, which is over the 12-month size that needs your confirmation. Should I build it?". I chose "Yes, build it".
  - It then called `generate_sales_report` with `confirm_large_report: true`. The TaskStatus widget showed the finished report: "Report ready · waiting for an admin's approval".
  - The Workflow's step list has no `await confirmation` step, so Claude used the fallback, not a task form. No task UI appeared.
  - Screenshots: `claude.png` (finished report), `claude-1-confirm.png`, `claude-2-running.png`, `claude-3-report-ready.png`, `claude-4-summary.png`.
- **ChatGPT** (Rosa, shared tier, `neondb`), run `d3f22e5d…`:
  - ChatGPT showed a "Confirm 18-month report" button. It called the tool with `confirm_large_report: true`, got the run id, and checked `get_report_status` until the report was ready.
  - It asked my permission for `approve_report` (Allow once), and the report was **published**. ChatGPT then checked it again with `get_report_status`.
  - Screenshots: `chatgpt.png` (published), and `chatgpt-1-confirm.png` to `chatgpt-8-workflow.png`.
- **Checked afterwards:**
  - in Neon, Ben's row is `awaiting_approval` and Rosa's is `published` with `approved_by` set. Each company's table holds only its own run;
  - `cf workflows instances list`: Rosa's run is `complete`, Ben's is `waiting` for approval.

## Honest notes and gaps

- **Neither client used the task protocol live**, because neither declares the Tasks extension yet (blank on the client matrix). The task path (handle, `tasks/get`, `input_required` form, `tasks/update`, `tasks/cancel`) is proven by TK-1 to TK-8 and T-1/T-2/R-1 over real MCP calls with real tokens, checked against the official `ext-tasks` schemas. The README of this step notes Tasks becoming available in Claude for some plans. On my account and on 2026-12-17 it didn't show, so I recorded what actually happened.
- The cancel was not demonstrated live (no client can call `tasks/cancel` yet). It is covered by TK-4 and T-2.
- ChatGPT said "only 12 of 18 months returned". That is correct: the seed has no orders before 2025-12, so those months are empty, not missing.
- The test log shows "uncaught" Workflow errors and pg "socket has been closed" lines. They come from the tests that time out, terminate or fail runs on purpose.
- The work-checker's live check may report 403. Cloudflare blocks Python's user agent; `curl` gets the correct 401.

## The four questions

1. **What does this step do, in two sentences?**
   It puts the MCP Tasks extension in front of step 13's durable report Workflow. A client gets a task handle at once and tracks it with `tasks/get`; it can answer a confirmation with `tasks/update` and stop the work with `tasks/cancel`. Clients without Tasks keep the plain `run_id` + `get_report_status` path, so the same report works everywhere.
2. **One design decision I made, and why.**
   Cancel terminates the Workflow run before it marks the row. A cancel that only changes the label leaves the real job running, and it would still save and publish later. TK-4 checks that the instance is `terminated`, the row is `cancelled` with `pages_read = 0` and no summary, and that a late confirmation changes nothing.
3. **One thing Claude proposed that was changed, and why.**
   Claude's first fix added a gate so a task only asked its question once the Workflow said `waiting`. The next test run and the Cloudflare docs (an early event is buffered) proved the gate wrong: in the local engine it never opened. It was removed, and the race was fixed in the test instead. The lesson I keep: every fix needs proof from a test or the docs. In the demo, the Workflow step list (not the chat text) showed the clients used the `confirm_large_report` path, which is why these notes say so.
4. **Where does the company identity come from, and which test proves isolation holds?**
   From the verified OAuth token, resolved once per request by the tenant module. The task id is only a lookup key inside the caller's own company, through `forTenant()` under row-level security. Proof: `test/tenancy/task-isolation.test.ts`:
   - T-1: another company's task is "Task not found" on get, update and cancel, identical to an unknown id, in both directions;
   - T-2: a teammate can't touch the starter's task;
   - R-1 and R-2: a starter removed while waiting means cancelled, and the removed user is refused at sign-in.

## Practice

Practice:

## Reflection questions and answers

**Q: Why is a task better than the model polling `get_report_status`?**
A: The client, not the model, owns the waiting. It gets a standard handle, a status it understands (`working`, `input_required`, `completed`, `failed`, `cancelled`), a poll interval and a way to cancel. The model no longer spends turns asking "is it done yet?".

**Q: What surprised me most?**
A: The SDK quietly moved `inputResponses` out of my request params. My handler code looked right, but the user's "confirm" would never have arrived. Only a real end-to-end test over MCP showed it.

**Q: What would break if I kept task state in memory?**
A: The next call may land on a different copy of the Worker, which would say "unknown task". Deriving the state every time from Neon and the Workflow makes every copy agree.

**Q: How do I know cancel really stops the work?**
A: TK-4 checks three things after `tasks/cancel`: the Workflow instance is `terminated`, the row is `cancelled` with no pages read and no summary, and a late confirmation changes nothing.

**Q: What did I do when the clients didn't support Tasks?**
A: I checked the official client matrix (blank for Claude and ChatGPT), kept the fallback tools, ran the real demo through them, and wrote down exactly which path each client took, proven by the Workflow's own step list rather than by the chat text.

**Q: Why must every task call check ownership, even inside one company?**
A: A task id is a lookup key, not a permission. If knowing the id were enough, a teammate could stop a colleague's work or answer their question. So get, update and cancel all check the caller against the run's own starter and role, and anyone who may not touch it gets the same "Task not found" as an unknown id (T-2).

**Q: Why is the starter re-checked when the confirmation arrives, not when the report started?**
A: A task can wait in `input_required` for up to a day, and the person may be removed in that time. Rights checked at the start are old news by then. The Workflow re-checks membership in D1 at the moment it wakes, so a removed starter means cancelled, not continued (R-1).

**Q: When should a tool NOT be a task?**
A: When it answers in a second or two. Lists, lookups and small writes stay normal tool calls, because a task adds a handle, polling and extra round trips for nothing. Only `generate_sales_report`, which can run for minutes and wait a day for a confirmation, became a task.

**Q: How would I explain Tasks vs Workflows to a client in one line?**
A: The Workflow is the engine that does the work durably; the task is the receipt the client holds to track it, answer it and cancel it.

**Q: What did this step teach me about testing?**
A: A green typecheck proves nothing about behaviour. Only real end-to-end calls over MCP, with real tokens and the real Workflow, found the lost `inputResponses`, the cancel race and the old tests. When a test failed, I ran it alone with timing logs and read the SDK, miniflare and the Cloudflare docs before changing code, so each fix hit the real cause.

**Q: What would I do differently next time?**
A: Write the end-to-end test of the answer path (`tasks/update`) first, before the handler. That bug would have shown up in the first five minutes.

## Reflection

- **What I learned:** A task is the client-facing face of a durable job. The Workflow does the work and survives retries and restarts; the Tasks extension gives any client a standard handle to track it, answer it (`input_required` → `tasks/update`) and cancel it. Three rules hold it together: the task id is never a permission, so every call checks ownership; cancel must stop the real work, not just the label; and rights are re-checked when a waiting job wakes up, not when it started. A client that doesn't support Tasks yet still gets the same report through plain tools.
- **What was hard, and how I got past it:** Three failures had causes I couldn't see in my own code: the SDK silently moved `inputResponses` into `ctx.mcpReq`, the local engine's `terminate()` cut a closing database socket, and old step-13 tests still expected the old shape. I ran each failing test alone with timing logs, read the SDK and miniflare source and the Cloudflare docs, and only then changed code. One first fix (a "waiting" gate) turned out wrong and was removed, which taught me to prove every fix with a test or a doc.
- **What I will learn next on my own:** The MCP Events extension (step 15), so the server can tell a client the moment a report is ready instead of being polled; and I will watch the client matrix so I can test my task path in Claude and ChatGPT the day they add Tasks support.
