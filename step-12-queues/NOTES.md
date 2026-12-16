https://learn-mcp-step-12.hafiznaveedchuhan.workers.dev/mcp

# Step 12 notes: Queues (background bulk imports)

Live server: https://learn-mcp-step-12.hafiznaveedchuhan.workers.dev/mcp
Route: On my own
Hours: in class 0 · at home 8 · total 8   (one long build day, 2026-12-16)

## What I built and how to run it

Stockroom's customers onboard with years of past orders. Importing them through one tool call would run out of time and take the whole import down if one row was bad. So the import now runs in the background on a Cloudflare Queue.

- **`bulk_import_orders`** (admin-only writer, the PRODUCER). It checks only what can refuse the WHOLE file:
  - the header must be exactly `customer_email,order_date,product,quantity`, with no `org_id`, company or user column;
  - at most 1,000 rows and 100,000 bytes.

  It then records the import in Neon, sends the rows to `learn-mcp-step-12-order-imports` in batches of 50, and answers at once with an `import_id`. Every message carries the tenant envelope (`orgId`, `userId`, `requestId`), copied from the verified request by `newEnvelope()`, never from the CSV.
- **The consumer** (`src/import-consumer.ts`, the Worker's `queue()` handler). Before EACH batch it re-checks the importer in D1 with `resolveEnvelope()`: are they still a member, still an admin? Then it writes the batch inside one `forTenant()` transaction for that company:
  - a savepoint per row, so one bad row never rolls back the others;
  - an order per good row, through `createOrderFromImportRow`;
  - one short reason per bad row.

  Each message is acked or retried on its own. Only database or network trouble is retried; a bad row is recorded, not retried.
- **`get_import_status`** (read-only). Progress is COUNTED from Neon: orders carrying this import's id, plus failed rows. It shows the first 10 failures with reasons and a count of the rest. Another company's import id gets the same "No import … in your company" as an id that doesn't exist.
- **Dead-letter queue** `learn-mcp-step-12-order-imports-dlq`. After 3 retries (30 s apart) a message lands there, and the same consumer marks its unsettled rows failed ("the server gave up on this row…"). So an import always finishes instead of waiting forever.
- **Migration 0014:**
  - `imports` and `import_row_errors`, with forced row-level security. The connector may SELECT and INSERT, UPDATE only `imports` (to mark one refused), and never DELETE or TRUNCATE.
  - `orders.source_import_id` and `orders.source_import_row`, with a unique index on `(org_id, source_import_id, source_import_row)`.

Run it (from `step-12-queues/`): `npm install`, `npm run typecheck`, `npm test`, `npm run dev`, `npm run deploy`. The queue and its consumer are declared in `cloudflare.config.ts` (`bindings.queue` and `triggers.queue`), in the same Worker that serves `/mcp`.

### Resources (none shared with earlier steps)
| Resource | Name |
|---|---|
| Worker | `learn-mcp-step-12` |
| Queue (main) | `learn-mcp-step-12-order-imports`: max batch 10 messages, 5 s batch timeout, concurrency 2, 3 retries, 30 s retry delay |
| Queue (dead letters) | `learn-mcp-step-12-order-imports-dlq` |
| D1 (auth) | `learn-mcp-step-12-auth` |
| KV (settings) | `learn-mcp-step-12-settings` |
| Hyperdrive | `learn-mcp-step-12-shared`, `learn-mcp-step-12-enterprise` (query caching off) |
| Neon branch | `step-12` (from `step-11`), migration 0014 on `neondb` and `stockroom_enterprise` |

## My decisions

- **The tool checks the file; the consumer checks each row.** The tool only refuses what makes the whole file wrong (header, size, role). Every row is validated in the consumer, with create_order's own rules, so a bad row becomes a failed row with a reason in `get_import_status`. A customer fixes 7 rows; they don't redo 120.
- **Progress is counted, never stored as a counter.** A queue delivers AT LEAST once. A counter would go up twice on a redelivery. Counting orders by `source_import_id`, plus the error rows, can't drift. The unique index is the last guard: the same CSV row can never become two orders, even if the lookup were skipped.
- **Authority is re-checked before every batch, not once at the start.** A 1,000-row import is 20 messages that may run minutes apart. If the importer is removed or demoted meanwhile, the next batch marks the import `refused` with a reason and writes nothing. That one refusal is written with the least role (`member`), which can only change that user's own running import.
- **Retry only what a retry can fix.** A malformed message, an import that isn't this company's and this user's, or a lost right is acked (a retry can't help). A Neon or Hyperdrive error is retried, and the DLQ catches what never succeeds.
- **One thing Claude proposed that I changed:** Claude's handoff planned for me to create every Cloudflare and Neon resource by hand. I asked it to run every command that holds no password itself: the Neon branch, D1, KV, both queues, the migrations, deploy, seed and embed. I kept only the two password steps: pasting the owner string into `.env.step-12`, and creating Hyperdrive. Fewer copy-paste mistakes, and still no secret ever reached the chat. The deploy secret was generated by a script, never printed, and its file deleted right after.

## Tenant isolation and authority at run time

- **The envelope, never the CSV, names the company.** The header refuses any extra column (`test/import-tool.test.ts` I-2: `org_id` and `company` columns refused, nothing recorded).
- **The consumer can't write into another company.** A message with company B's envelope carrying company A's import id writes nothing in either company (`test/tenancy/import-authority.test.ts` T-1, both directions).
- **Not found is not a leak.** `get_import_status` with the other company's id gives the same answer as an unknown id (T-2).
- **The tier still decides the database.** An enterprise import lands only in `stockroom_enterprise` (T-3).
- **Removed mid-import:** after batch 1 the importer is removed with `remove_member`. Batch 2 writes nothing, and the status is `refused`, "the person who started it is no longer a member of the company" (R-1).
- **Demoted mid-import:** the same, with "no longer an admin" (R-2).
- **Idempotency:** the same message delivered twice leaves orders and counts unchanged (`test/import-consumer.test.ts` C-2). A dead-lettered message fails only the unsettled rows (C-4). The connector can't DELETE or TRUNCATE the new tables (C-7).

## Tests

- Full suite (`npm test`, in the Workers runtime against the Neon test branch): **44 test files, 306 tests, all passed** (1,443 s). `npm run typecheck`: exit 0.
- New in step 12 (17 tests):
  - `test/import-tool.test.ts`: I-1 (real queue, a 51-row CSV finishes as 3 done + 48 failed), I-2 refusals, I-3 rate limit, I-4 annotations;
  - `test/import-consumer.test.ts`: C-1 to C-7 (good and bad rows, redelivery, retry, DLQ, more than 10 failures, malformed message, connector privileges);
  - `test/tenancy/import-authority.test.ts`: T-1 and T-2 in both directions, T-3, R-1 (removed) and R-2 (demoted).
- Updated: the tool lists (23 tools, 10 writers), the admin-only list in `skills-boundary.test.ts` (E-2), and the readable-table counts (12).

## Client support (live)

The same `sample-import.csv` (120 rows, 3 batches, 7 planted bad rows) was imported in both clients against the deployed Worker.

- **Claude** (Ben, enterprise tier, `stockroom_enterprise`): import `a3df2a4e…`. Claude called `bulk_import_orders`, then polled `get_import_status` until finished: **113 done, 7 failed**, with a table of the failed rows and reasons. See `claude.png` (status and failed rows) and `claude-1-started.png` (the import being started).
- **ChatGPT** (Rosa, shared tier, `neondb`): it first asked me to confirm the 120 rows, because the tool's description says so and calling it twice imports twice. Then import `e8c9978c…`, 3 batches: **113 done, 7 failed**. See `chatgpt.png` (final report and failed rows), plus `chatgpt-1-request.png`, `chatgpt-2-confirm.png`, `chatgpt-3-started.png` and `chatgpt-4-verified.png`.
- **The 7 failures, the same in both:**

  | Row | Reason |
  |---|---|
  | 12 | unknown product |
  | 27 | unknown customer |
  | 41 | date in the future |
  | 58 | quantity 0 |
  | 73 | date not YYYY-MM-DD |
  | 96 | quantity over 1,000 |
  | 110 | only 3 cells |

- After both imports, `cf queues metrics get` showed **backlog 0** on both queues: nothing stuck and nothing dead-lettered.

## Looking ahead: file uploads

Today the CSV travels as text inside the tool call, so it passes through the model's context. That is why it is capped at 100 KB, and why both clients had to rebuild the file's text from the attachment.

Once clients support MCP's File Uploads extension, `bulk_import_orders` would change like this:
1. The tool hands the client a short-lived, pre-signed upload URL for Cloudflare R2, under a key built from the verified token: `org:<orgId>:imports:<importId>.csv`.
2. The client uploads the file straight to R2 over HTTPS, so the bytes never touch the model.
3. The queue message carries only the import id, the R2 key and the tenant envelope. The consumer streams the file from R2 in batches of 50 and checks that the key starts with the envelope's `org:<orgId>:`.
4. The 100 KB limit can grow, while the 1,000-row limit per import stays as a business rule.

## Honest notes and gaps

- `bulk_import_orders` is not idempotent: the same CSV sent twice imports twice. Both clients warned about this, and the tool asks for a confirmation of the row count first.
- To keep the tests green I changed two existing tests:
  - `test/router.test.ts`'s end-to-end test needed more than the 60 s default (sign-ups and owner connections from my machine to Neon are slow), so it now has 180 s like the other end-to-end tests;
  - `test/tenancy/database.test.ts` now expects 12 readable tables (10 before step 12).
- `compatibilityDate` stays 2026-12-04: the test runtime (workerd via vitest-plugin 1.10.0) rejects later dates.
- Migration 0014 was also applied to the shared dev branch (`step-08-dev`). It only adds tables and columns.
- My first ChatGPT sign-up didn't complete, so at first only Ben existed in this step's D1. I signed up again as Rosa, and then her company was seeded on the shared tier.
- The work-checker's live check reports 403. Cloudflare blocks Python's user agent; `curl` gets the correct 401. Its secret warnings point at git-ignored `.env*` and `.dev.vars` files that are never committed.

## The four questions

1. **What does this step do, in two sentences?**
   It turns a big CSV of past orders into a background import: the tool answers at once with an import id, and a Cloudflare Queue writes the rows in batches of 50, safely even when a message is delivered twice. `get_import_status` shows progress and every failed row with its reason, and a removed or demoted importer stops the remaining batches.
2. **One design decision I made, and why.**
   I count progress from Neon instead of keeping a counter. A queue delivers at least once, so a counter could count a batch twice. Counting orders by `source_import_id`, with a unique index on `(org_id, source_import_id, source_import_row)`, means a redelivery can neither inflate the progress nor create a duplicate order (C-2 proves it).
3. **One thing Claude proposed that I changed, and why.**
   Claude planned for me to create every Cloudflare and Neon resource by hand. I asked it to run every command that holds no password itself and leave me only the two password steps (the owner string and Hyperdrive). It was faster with fewer mistakes, and no secret entered the chat. I also made sure ChatGPT really ran the import after it stopped to ask for confirmation, instead of taking the first screenshot.
4. **Where does the company identity come from, and which test proves isolation holds?**
   From the verified OAuth token. The tool copies `orgId`, `userId` and `requestId` into the message's envelope, the consumer re-checks that user's membership and role in D1 before every batch, and it writes only inside `forTenant()` for that company, under row-level security. Proof: `test/tenancy/import-authority.test.ts`:
   - T-1: B's envelope with A's import id writes nothing;
   - T-2: another company's id is "not found";
   - T-3: enterprise rows stay in their own database;
   - R-1 and R-2: a removed or demoted importer's later batches are refused.

## Practice

Practice: _(answer the 15 questions in the README yourself, without AI, before looking at the key; the practice-questions skill gives you this line)_

## Reflection

- **What I learned:** A queue changes the shape of a tool. The tool stops doing the work and starts PROMISING it: it validates what it can, hands back an id, and a separate consumer does the work later, maybe twice and maybe after the user lost their rights. So every write must be idempotent, progress must be counted rather than stored, and authority must be re-checked at the moment of each write, not at the moment of the request.
- **What was hard, and how I got past it:** The tests were green locally, but the full suite then showed 2 failures and a timeout in code I hadn't touched: the readable-table count and a slow end-to-end router test. I learned to read a failure before "fixing" it. One was a count my new tables changed, and the other was a 60 s budget that a slow network ran past; it passed with a longer timeout. In the live demo, ChatGPT stopped to ask for confirmation, and the import had not run yet. I sent the confirmation instead of taking the first screenshot.
- **What I will learn next on my own:** Cloudflare Workflows (step 13), for jobs with ordered steps, waits and per-step retries. And the MCP File Uploads extension with pre-signed R2 uploads, so a large import never passes through the model's context.
