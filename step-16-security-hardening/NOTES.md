https://learn-mcp-step-16.hafiznaveedchuhan.workers.dev/mcp

# Step 16 notes: Security hardening

Live server: https://learn-mcp-step-16.hafiznaveedchuhan.workers.dev/mcp (deployed 2026-12-17, version `64d6ebb3-296e-4622-88c0-e368a898f409`)
Route: On my own
Hours: in class 0 · at home 7 · total 7
Defence video: not needed (step 16 is not a milestone; the next one is step 18)

## What I built

Stockroom's clients asked for a security review before they connect real customer data. Step 16 hardens the step 15 server. It adds no new feature, so every change is a control with a test that proves it. The full threat model is in `SECURITY.md`: 7 assets, 7 attackers, 8 entry points and 14 ranked risks (R1 to R14). Each risk has the control already in place, the fix made in step 16 and the test that proves it. It also has the tenant isolation table and the secret rotation table.

| Phase | What changed | Main files | Proof |
| --- | --- | --- | --- |
| P1 setup | Copied step 15; new Worker `learn-mcp-step-16`, D1 `learn-mcp-step-16-auth`, KV, 4 queues, Workflow, Neon branch `step-16`, 2 Hyperdrive configs (caching off); new secret `REQUEST_STATE_KEY` | `cloudflare.config.ts` | typecheck |
| P2 threat model | `SECURITY.md` | `SECURITY.md` | n/a |
| P3 tokens and scopes | 3 scopes `stockroom:read`, `stockroom:write`, `stockroom:admin`; one table maps all 28 tools and the `tasks/*`, `events/*`, `skills/*` methods; consent grants only what the role allows (member: read+write, admin: all 3) through a Better Auth `hooks.before` on `/oauth2/consent`; a missing scope gets HTTP 403 `insufficient_scope` with `resource_metadata` | `src/scopes.ts`, `src/auth.ts`, `src/index.ts`, `src/server.ts` | `test/scopes.test.ts` (9), `test/tokens.test.ts` (8) |
| P4 confirmations | `remove_member` (type the email), `clear_draft` (type `CLEAR`), `approve_report` (type the period), `add_policy_document` when it REPLACES (type the old title). Elicitation form for modern clients that declare elicitation, plus a plain two-call fallback (`confirmation_token` + `confirm_text`). The state is sealed with `createRequestStateCodec` (HMAC, 5 minutes), bound to company + user + method, with the tool, an args hash and the word in the signed payload | `src/confirm.ts`, `src/server.ts` | `test/confirm.test.ts` (11) |
| P5 input, injection, authority | All input schemas strict (8 read tools were `z.object`); injected instructions in customer, product and member names only ever appear inside «»; a demoted admin loses a teammate's task on the next call; no `innerHTML` or `eval` in widgets | `src/server.ts` | `test/validation.test.ts` (2), `test/injection.test.ts` (4), `task-isolation.test.ts` R-3 |
| P6 secrets, limits, audit | No secret in logs or responses; the write limit now also covers `events/subscribe`, `events/unsubscribe`, `tasks/update`, `tasks/cancel`; append-only `audit_log` (migration 0018) plus one JSON log line per tool call | `src/audit.ts`, `src/user-state-client.ts`, `db/migrations/0018_audit_log.sql` | `test/secrets.test.ts` (3), `test/limits.test.ts` (1), `test/audit.test.ts` (5) |

### Resources (none shared with earlier steps)

- Worker `learn-mcp-step-16`; Workflow `learn-mcp-step-16-sales-report`
- D1 `learn-mcp-step-16-auth` (`cd270b0a-4a33-4304-8307-58ecd0569bcf`); KV SETTINGS_CACHE `b7c0aeca86864ebbada6eee8b2361cd6`
- Queues `learn-mcp-step-16-order-imports`, `-order-imports-dlq`, `-events`, `-events-dlq`
- Neon branch `step-16` (`br-round-lake-bdwsopvt`, from step-15); migrations 0001 to 0018 applied to `neondb` and `stockroom_enterprise`
- Hyperdrive `learn-mcp-step-16-shared` (`ef7c4c93ff5d4461baeed02255cec367`), `learn-mcp-step-16-enterprise` (`b424a7ab477b47ca9eb18be3a0c5057f`), caching off
- Secrets: `BETTER_AUTH_SECRET`, `REQUEST_STATE_KEY` (new, at least 32 bytes)
- Cloudflare Workers Paid plan ($5/month), bought because the account had more than 10 D1 databases. A budget alert of $5 is set in the Cloudflare dashboard.

## My decisions

- **Scopes are the first guard, the D1 role is the second.** A forged admin scope for a member still fails at the role check (`scopes.test.ts` S8). A token never decides alone.
- **Consent narrows scopes by role on the server.** The hook rewrites the consent body to requested ∩ (OIDC ∪ role scopes). A member who asks for admin gets read+write only.
- **Two ways to confirm, one sealed state.** The form works only for 2026-07-28 ("modern") requests from clients that declare elicitation, because the legacy lane can't send server-to-client requests. Every other client gets the two-call fallback, so confirmations work everywhere.
- **The confirmation comes AFTER the role or stage check.** A member gets 403 and never sees a confirmation. A report in the wrong stage gets its normal error.
- **What is bound.** The codec's `bind` is company \0 user \0 method; only an HMAC tag of it is stored. The tool, the args hash and the expected word are in the signed (readable, not secret) payload.
- **Audit through one wrapper.** `createServer` wraps `registerTool` once, which also catches `registerAppTool`, so no tool can be forgotten. Write and admin tools get a row; every tool gets a log line.
- **Rate-limit refusals on protocol methods are JSON-RPC -32600.** There is no rate-limit code in the spec. The message is the same as for the tools.

## Tenant isolation

Each case has a passing test, listed in `SECURITY.md` section 6:
- **Guessed ids:** orders and cursors, `run_id`, task id, `import_id`, event cursors, `document_id` and drafts are each tested cross-company.
- **Injected text:** `injection.test.ts`.
- **Shared caches:** KV settings under `org:<orgId>:settings`, private skills, Durable Object names.
- **Stale authority:** removal and demotion, for imports, reports, tasks and events.
- **Cross-company confirmation replay:** `confirm.test.ts` CF-6 (fallback) and CF-10 (form, refused at the seam with -32602).

## Bugs and surprises the tests found

1. **A sed rename broke the queue names.** Renaming `step-15-events` to `step-16-security-hardening` turned the queues into `learn-mcp-step-16-security-hardening`. Fixed by hand to `learn-mcp-step-16-events[-dlq]`.
2. **Old tests broke because of the new scopes, as expected.** A member calling an admin tool now gets HTTP 403 before the tool runs, not a tool error. Updated in `company`, `add-policy`, `report-tools`, `import-tool` and `roles`. Tests that hand-signed tokens with `scope: "openid"` now use the real granted scopes (`auth`, `tenancy/authority`).
3. **Old tests broke because of the new confirmations, as expected.** Calls to the four confirmed tools now go through `callConfirmed` or `callConfirmedIfAsked` (`test/confirm-helpers.ts`).
4. **The rate limit is a 60-second window, and calls became slower.** Every write call now also writes an audit row in Neon, so 20 sequential calls took about 100 seconds and the window passed. The 20 writes now go at once (`Promise.all`) in `limits`, D-4, I-3 and RT-4.
5. **A member's call no longer counts toward the write limit.** A member's call to an admin tool now stops at the scope check, before the limit. RT-4 and I-3 now spend the 20 writes on `clear_draft` first calls, which count and change nothing.
6. **The query checker refuses `VALUES`.** Its rule needs `INSERT ... SELECT $1, ...`, so `insertAudit` was rewritten that way.
7. **The owner can't `SET ROLE` to the connector by default.** `audit.test.ts` AU-3 now grants itself `SET` inside the transaction, as `data-matrix` does.
8. **The member list used its own data note.** `list_company_members` now uses the shared `USER_DATA_NOTE`.
9. **Some failures were Neon, not the code.** Under the full-suite load, a few tests timed out or got "Connection terminated" (sales, tenancy/tools T1, report-tasks, task-isolation T-2). Each passed when run alone.

## Tests

- New files: `scopes` 9, `tokens` 8, `confirm` 11, `validation` 2, `injection` 4, `secrets` 3, `limits` 1, `audit` 5; new test R-3 in `tenancy/task-isolation`.
- Full suite after P3+P4: 56 files, 402 passed, 8 skipped. The 4 files that failed under load passed alone (41/41).
- Full suite after P5+P6 (2026-12-17 evening, 38.5 min): 61 files, 420 passed, 5 failed. The failures were timeouts and "could not read the sales database" in add-policy A6, company 3, create-order rollback, router end to end and search S6.
- Rerun alone: router and search then passed. add-policy, company and create-order failed again, but on DIFFERENT tests each run, with "proxy request failed, cannot connect to the specified address" (network to Neon). A small DB test (query-check, 9/9) passed in between.
- Confirmed in session 3 (2026-12-17, one file at a time): company 15/15 and create-order 8/8 passed. add-policy failed only on A6, again a 60 s timeout. Measured alone, A6 took 73 s: since step 16, each replace is two calls (confirmation, then the real call), each with an audit row, for both companies. So I gave A6 alone a 150 s timeout, with a comment saying why. The other tests keep 60 s. Rerun: add-policy 8/8 (A6 114 s).
- In one rerun A2 hung, but its tool call had finished ("outcome":"ok"). The test's own owner connection to Neon hung after "This socket has been closed". That is the network, not the server, which is why a different test failed each time.
- Result: all 61 files pass (the 5 that failed under load pass alone, and add-policy passes after the A6 timeout). 425 tests.
- Typecheck (`tsc --noEmit`): clean.

## Client support

Checked on 2026-12-17 from the live `"audit":"tool_call"` log lines (`cf observability tail`) and the screenshots. I checked in D1 who used which client: **Claude** was **ben, admin of ben's company** (moved to the enterprise tier, `stockroom_enterprise`) and **ChatGPT** was **Rosa, admin of Rosa's company** (shared tier, `neondb`). Both companies were seeded with the same demo data and embedded with bge-m3.

| | Claude | ChatGPT |
| --- | --- | --- |
| Era of every tool call | `modern` (2026-07-28) | `modern` (2026-07-28) |
| Scopes granted at consent (admin) | `stockroom:read`, `stockroom:write`, `stockroom:admin` | the same |
| `clear_draft` confirmation | **elicitation form** ("learn-mcp-step-16 requests your input … type the word: CLEAR"), `claude-4.png` | **two-call fallback**: the first call returned the summary, ChatGPT asked me to type `CLEAR`, and the second call cleared it (`chatgpt-5.png`, `chatgpt-6.png`) |
| Log outcomes for `clear_draft` | `confirmation_requested`, then `ok` | `confirmation_requested`, then `ok` |

Both clients send modern requests, but only Claude declares elicitation, so the server (`src/confirm.ts`: modern AND elicitation) showed Claude the form and gave ChatGPT the fallback. That is the design working: one sealed state, and a confirmation in both clients. ChatGPT also showed its own "Confirm & Create Order" card before `create_order` (`chatgpt-2.png`). That card comes from ChatGPT, not from my server, because `create_order` is not one of the four confirmed tools.

## Demo (screenshots in this folder)

- **The server still works:** list orders (`claude.png`, `chatgpt.png`); create an order for ayesha@ayeshastore.example, 2 × Basmati Rice 5kg = 3,700, SO-2026-0101 in each company (`claude-2.png`, `chatgpt-3.png`); add to draft and view it (`claude-3.png`, `chatgpt-4.png`).
- **A confirmation:** `clear_draft` (see the table above).
- **A refused request:** a call with a bad token gets `HTTP/1.1 401 Unauthorized`, `WWW-Authenticate: Bearer error="invalid_token"` (checked with curl after the deploy, `curl-401.png`). Without a token it is also 401, and the metadata lists the three scopes.
- **Injection:** `npx vitest run test/injection.test.ts` passes, 4 of 4 (I-1 to I-4) in 194 s (`injection.png`). The "This socket has been closed" lines in it are the Neon network noise described under Tests. They did not fail any test.

## Honest notes and gaps

- **The audit row is written in its own transaction, right AFTER the tool's.** A crash between the two can lose that row. The log line is the second record.
- **`tasks/*` and `events/*` writes are only logged.** They go through `tenantLog`; they get no `audit_log` row.
- **No per-request `/mcp` limit.** There is no limit on every `/mcp` request (Cloudflare rate-limit binding). It is recorded as a next step.
- **`list_company_members` has scope read, but the D1 role check makes it admin-only.** It still has two guards.
- **The work-checker's `--live` call got HTTP 403, not 401.** It was Cloudflare's edge, not my server: `error code: 1010`, the browser integrity check refusing the checker's `Python-urllib` user agent. The same request with curl's user agent gets my server's 401 with `resource_metadata`, and Claude and ChatGPT both signed in through it.

## Practice

Not answered yet. I left the step 16 practice questions for a later closed-book sitting (they are not graded).

## Reflection questions and answers

**Q: Why scopes, when every tool already checks the role in D1?**
A: Two locks are better than one. The scope stops a call at the door (HTTP 403 before the tool runs). The D1 role check still catches a forged or stale token (`scopes.test.ts` S8).

**Q: Why does consent narrow scopes on the server?**
A: The client asks for scopes, but the server decides. A member who asks for admin gets read and write only.

**Q: Why two kinds of confirmation?**
A: Not every client can show a form. In the live demo Claude showed the elicitation form and ChatGPT used the two-call fallback. Both confirmed `clear_draft` with the same sealed state.

**Q: What stops a confirmation from being replayed?**
A: It is sealed with HMAC (`REQUEST_STATE_KEY`), lives 5 minutes and is bound to company, user, tool and arguments. Another company's retry is refused (CF-6, CF-10).

**Q: How does the server treat injected text in the data?**
A: As data, never as an order. Names from the database are shown only inside «» with a data note, widgets never render them as HTML, and the injected text can't cause a write (`injection.png`, 4/4).

**Q: Why an audit row for every write?**
A: When a client asks "who did this?", the answer must come from the server, not the chat. Every write and admin call gets an `audit_log` row, and every tool call gets one JSON log line.

**Q: How did I prove it live, not just in tests?**
A: I deployed, checked that `/mcp` gives 401 without a token and with a bad one, that the metadata lists the three scopes, and in D1 who signed in from which client. Then I read the audit log lines to see each client's era.

**Q: What did a slow test teach me?**
A: Measure before changing anything. A6 kept timing out, so I timed it: 73 s, because security added a confirmation and an audit row to every replace. I raised the limit for that one test only, with a comment. The other failures were the Neon network, so I left them alone.

## Reflection

- **What I learned:** Security is a list of real risks, each closed by a control and proven by a test. Scopes stop a call at the door, the D1 role is the second lock, destructive tools ask for a sealed confirmation that one company can't replay for another, data is never treated as an instruction, and every write leaves an audit row.
- **What was hard, and how I got past it:** The full suite failed on different tests each run. I ran the files one by one, read the logs and timed the slow test. A6 was really slower (73 s) because of the new confirmation and audit, so I gave that one test more time. The rest was the Neon network dropping connections, not my code.
- **What I will learn next on my own:** A per-request limit on `/mcp` with Cloudflare's rate-limit binding. Writing the audit row in the same transaction as the tool's write, so a crash can't lose it. Then steps 17 and 18: tests and observability, then the production deploy.
