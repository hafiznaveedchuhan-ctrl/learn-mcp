# Step 21 handoff — Stockroom Inventory

**Paused on December 20, 2026. Release decision pending.** Wait for the FDE to resume. ChatGPT is the priority. Claude web and Desktop are deferred and the Lahore diagnostic is stopped. Leave production and earlier steps untouched. Do not commit, push or tag. Obtain approval before incurring additional charges.

**Resume point.** The staging tool catalog changed after the last failed ChatGPT prompt. The next evidence needed is the tool list imported by ChatGPT after a metadata refresh. No refresh result has been recorded. Do not repeat the A100 prompt or the Karachi SDK diagnostic just to reproduce the same evidence.

## Completed work and scope

- Work lives in [step-21-capstone-mcp-app](step-21-capstone-mcp-app/). Read the [approved plan](step-21-capstone-mcp-app/STEP-21-IMPLEMENTATION-PLAN.txt), [NOTES](step-21-capstone-mcp-app/NOTES.md) and [verification record](step-21-capstone-mcp-app/VERIFICATION.md) before resuming. The working tree has no verified release commit or Step 21 tag.
- Implemented 23 MCP tools and four React MCP Apps screens for stock, private reorder drafts, purchase orders and reporting. The Worker also provides text results, supplier terms and a weekly stock review. Reorder calculations include only outstanding approved incoming quantities. Receipts support partial delivery and safe retries.
- Better Auth uses D1 for authentication and current membership checks. The verified token selects the company. Durable Objects isolate private drafts. Neon uses transaction-local tenant context and forced row-level security on 11 business tables. Preserve these controls. Never use host credentials to replay a request.
- [CLIENT.md](step-21-capstone-mcp-app/CLIENT.md) records fictional Karachi Traders discovery. The baseline, targets and proposed prices are simulated. No real interview, commercial agreement, human oracle or acceptance decision has been verified.

## Last confirmed staging deployment

| Item | Recorded evidence |
|---|---|
| Worker | `learn-mcp-step-21-staging` at [the staging MCP endpoint](https://learn-mcp-step-21-staging.hafiznaveedchuhan.workers.dev/mcp) |
| Active at last deployment check | `03cb5753-0874-486c-8f3b-ce671fa49bba`, 100% staging traffic from December 20 at 09:01:56 PKT |
| Previous staging version | `af237d9a-8b81-40d0-9842-766a8a441cd1`. This version fixed the PKR display rounding and was used for the authenticated diagnostics. |
| Isolated storage | D1 `learn-mcp-step-21-staging-auth` with three migrations. Hyperdrive `learn-mcp-step-21-staging-db` with query caching disabled. Neon project `learn-mcp-step-21-staging`, branch `step-21-staging`, database `inventory`. |
| Latest change | [Server registration](step-21-capstone-mcp-app/src/server.ts) now advertises OAuth requirements under `_meta.securitySchemes` for all 23 tools. Enforcement, tenant boundaries and inventory data were unchanged. |

## Verified checks and their limits

- **Local regression on the metadata change.** All 14 Worker tests passed, including serialized scope declarations, 16 tool-to-widget associations, SDK discovery, read-only results, scope refusal and isolation. TypeScript, architecture, static security, PostgreSQL checks, all 25 prompt definitions and simulated Chrome widget checks passed. A form-encoded OAuth body warning persisted.
- **Earlier staging evidence.** Synthetic OAuth users exercised private drafts, staff denial, foreign-order isolation, approval, rejection, partial receipt replay, issues, corrections and monthly reporting. Chrome rendered four deployed resources in a test host. The images under `verification/browser/` are harness evidence only.
- **Named tenant checks before the metadata change.** The Karachi manager's read-only SDK session returned A100 on hand 4, incoming 18, position 22, a matching dashboard and four UI resources. Restricted database checks showed Lahore A100 on hand 77 and PO-900 visible only in Lahore. The Lahore SDK attempt timed out and later attempts failed the organization check before inventory calls. Do not resume them during the ChatGPT investigation.
- **After deployment.** Anonymous MCP returned 401 with the expected challenge. Both OAuth discovery documents returned 200 and S256 was advertised. There is no confirmed authenticated ChatGPT tool execution or widget capture on this version. The earlier SDK result cannot establish host success.

## ChatGPT failure record

All times below are December 20, 2026, Asia/Karachi. The [detailed timeline](step-21-capstone-mcp-app/VERIFICATION.md#host-integration-investigation-on-2026-12-20) includes request IDs.

1. At 07:47:22 the OpenAI client sent `server/discover` and `tools/list` over MCP 2026-07-28. Both returned HTTP 200. The response bodies and ChatGPT's imported catalog were unavailable in telemetry.
2. The FDE reported that ChatGPT could not show stock. After explicitly selecting the plugin, ChatGPT again reported unavailable inventory tools. The request was “How many A100 units do we have right now? Show me the stock table.” No new staging `/mcp` request appeared between 08:44 and 08:58. The 08:39 stock and dashboard successes came from the separate SDK diagnostic.
3. The ChatGPT grant matched the Karachi manager membership and staging resource and included read access. The local serialized catalog omitted per-tool OAuth declarations. That omission was corrected in the 09:01 deployment. The last recorded check at 09:02:45 showed no new OpenAI discovery or invocation in the five-minute window.
4. An independent clean browser encountered a verification challenge on chatgpt.com. That HTTP 403 came from the host website and provides no evidence of a Worker authorization failure.

**Unresolved hypotheses.** Stale or rejected catalog metadata, tool enablement, workspace restrictions or host-side tool selection may explain the failure. The missing OAuth declarations were confirmed. Their causal role remains unknown. A valid refresh grant alone does not prove successful access-token refresh or a successful tool call.

## Next steps when the FDE resumes

1. **Only immediate manual action.** In ChatGPT Plugins, open the existing Stockroom Inventory Staging connection and select **Refresh** once. Record the PKT time and whether `get_stock_levels`, `get_inventory_dashboard` and `get_reorder_suggestions` appear. If Refresh is missing or fails, capture the settings page or exact error with private details cropped out. Leave the connection in place.
2. **Agent check.** Correlate that timestamp with the staging Worker version, OpenAI user agent, discovery methods, HTTP status and request IDs using [OBSERVABILITY.md](step-21-capstone-mcp-app/OBSERVABILITY.md). Separate discovery, tool execution and rendering. If no request arrives, inspect installation and workspace permissions. If a request fails, investigate the observed status or JSON-RPC error before changing code.
3. **After new evidence.** Use the [ChatGPT run sheet](step-21-capstone-mcp-app/evals/CHATGPT.md). Verify the A100 read and capture working stock, pending-purchase and dashboard widgets in ChatGPT. Record sanitized screenshots and tool outcomes in [results.md](step-21-capstone-mcp-app/evals/results.md). Current counts are **0/25 scored ChatGPT cases and 0/3 confirmed ChatGPT widget captures**. The two failed manager reproductions are unscored because E03 requires staff.
4. **Remaining gates.** Four manager reads can run once tools are available. Three manager write cases require isolated fixtures and 18 staff cases require verified staff access. Preserve the named fixtures. Keep both Claude evaluations pending. Remote CI, rollback rehearsal, the FDE-owned oracle, client trial and acceptance, reflection, demo and defence remain open. Production requires separate authorization.

---

<details>
<summary>Historical handoff from December 5, 2026 — Steps 04 and 05</summary>

The following notes preserve the old workflow for reference. They are not current instructions for Step 21. In particular, do not run the historical deployment, migration or Git checklist for this paused task.

## 0. Who and where

- Learner: HAFIZ NAVEED UDDIN. Fork: `hafiznaveedchuhan-ctrl/learn-mcp` (synced with `panaversity/learn-mcp`).
- Machine: Windows 11. Local clone: `C:\Users\DELL\Desktop\hafiz naveed uddin\learn-mcp`
- Tools:
  - Claude Code (Claude project threads);
  - GitHub Desktop for every git write;
  - Wrangler 4.169.0;
  - Node and npm;
  - MCP Inspector.
- Language: the learner writes in Roman Urdu or English. Answer in a simple Roman Urdu/English mix.
- Cloudflare account subdomain: `hafiznaveedchuhan.workers.dev`

## 1. Standing rules (repeat them in every prompt; they never change)

1. **No git writes by Claude:** no commit, push, tag, branch or any write. The learner does them in GitHub Desktop. Claude may read `git status`, `git diff` and `git log`.
2. **No deploy and no account-changing commands by Claude:**
   - not `wrangler deploy`;
   - not `wrangler secret put`;
   - not `wrangler kv namespace create`;
   - not `wrangler d1 create`;
   - not `--remote` migrations;
   - not Neon branch or project creation.

   Claude tells the learner the exact command, and the learner runs it.
3. **Never create, read or print `.dev.vars`.** The learner generates secrets (`npx auth secret`) and creates `.dev.vars` from `.dev.vars.example`. Claude only edits `.dev.vars.example`, with placeholders. (This is saved in Claude memory as `never-touch-dev-vars`.)
4. **Never edit `README.md`, `AGENTS.md`, `CLAUDE.md` or `SUBMITTING.md`,** or anything in `.claude/skills/`. Write-ups go in the step's `NOTES.md`.
5. **Use `createMcpHandler` (agents/mcp/server) only, never `McpAgent`.** Use MCP SDK v2 `@modelcontextprotocol/server`, never `@modelcontextprotocol/sdk`.
6. **Plans:**
   - use plan mode for big changes;
   - ALWAYS save the full plan as a `.txt` in the session scratchpad (update the same file) and give the full absolute path plainly (saved in Claude memory as `plans-as-txt`);
   - the learner asks "file kha save ha" if they can't see it.
7. **One README prompt at a time.** Stop after each prompt, and don't start the next until told.
8. **Pin exact versions** when installing.
9. **If Claude starts a dev server, it must stop it when done** and say so. A leftover `wrangler dev` once held port 8787.
10. **Use only real facts** (code, tests, outputs) in NOTES.md, and never invent results.
11. **Before saying "done":** run `npm run typecheck` and `npm test`, and report the test count and the files changed.

## 2. Status of every step

| Step | Folder | Status | Tag | Live URL |
|---|---|---|---|---|
| 00 | step-00-readiness-check | Done | `step-00-done` | n/a |
| 01 | step-01-hello-world | Done | `step-01-done` | https://learn-mcp-step-01.hafiznaveedchuhan.workers.dev/mcp |
| 02 | step-02-tool-design | Done | `step-02-done` | https://learn-mcp-step-02.hafiznaveedchuhan.workers.dev/mcp |
| 03 | step-03-resources-and-prompts | Done | `step-03-done` | https://learn-mcp-step-03.hafiznaveedchuhan.workers.dev/mcp |
| 04 | step-04-auth | Done, committed and pushed | `step-04-done` | https://learn-mcp-step-04.hafiznaveedchuhan.workers.dev/mcp |
| 05 | step-05-relational-databases | **NEXT: not started** (only the bootcamp README is in the folder) | n/a | n/a |

The latest commits on `main`:
- `52f6fee` step-04: NOTES.md with four questions and reflection
- `36a3363` step-04: security review fixes (57 tests)
- after them, upstream merges: the student guide, Part II, and the exam-prep steps 22 to 24

**Still open from step 04:**
- **Defence video.** Step 04 is a milestone (milestones: steps 4, 8, 10, 15, 18 and 21), so a project defence video is required (SUBMITTING.md section 10). `step-04-auth/NOTES.md` line 3 still says `Defence video: TODO`. **Learner's decision:** record the step 04, 08 and 10 defence videos together after step 10, each one in its own step folder, and add each link then. Don't ask about it before step 10.
- **Submission form.** Submit, or update the response, with: the fork URL, last step = 04, and the step 04 `/mcp` URL.
- **`.agents/` folder.** It is untracked at the repo root (it holds skills: build-mcp-app, build-mcpb, build-mcp-server, todo-tracker). Decide whether it belongs in the fork. Don't commit it by accident.

## 3. Step 04: what exists (the code step 05 copies)

**Stack and pinned versions:**
- `better-auth`, `@better-auth/mcp`, `@better-auth/cimd`, `@better-auth/oauth-provider`: all 1.7.29
- `auth` CLI (dev dependency): 1.7.29
- `agents`: 0.34.1
- `@modelcontextprotocol/server`: 2.4.0
- `zod`: 4.6.7
- Vitest 5.1.2 with `@cloudflare/vitest-plugin` 1.10.0
- TypeScript 7, noEmit

**Settings:**
- `compatibility_date`: "2026-12-03"
- `wrangler.jsonc`:
  - `"alias": { "zod/v4": "zod" }` (REQUIRED, otherwise "ZodLazy is not a constructor")
  - `"workers_dev": true`, `"preview_urls": false`
  - observability on

**Step 04 resources (never reuse them in step 05):**
- Worker `learn-mcp-step-04`
- KV `learn-mcp-step-04-notes`, id `dd40d880001344598c96e31dd6b099d2`, binding `NOTES`
- D1 `learn-mcp-step-04-auth`, id `3da65cea-c3aa-4528-a6c6-9eed83e4f444`, binding `AUTH_DB`
- `BETTER_AUTH_URL` var = `https://learn-mcp-step-04.hafiznaveedchuhan.workers.dev`
- Secret `BETTER_AUTH_SECRET`

**Files in `step-04-auth/`:**
- `src/auth.ts` — `createAuth(env)`. Better Auth with:
  - `jwt({ disableSettingJwtHeader: true })`
  - `organization({ creatorRole: "admin" })`
  - `mcp({...})`, which is the OAuth server:
    - `resource` = `<URL>/mcp`
    - `loginPage` /sign-in, `consentPage` /consent
    - `postLogin` /select-company, shown only for users with 2+ companies; it reads companies from D1 `member`
    - `customAccessTokenClaims` → `org_id`
    - DCR on, as a fallback
  - `cimd({ fetchClientMetadataResource: workersCimdFetch, metadataProfile: "mcp-2026-07-28" })`

  Other settings in the same file:
  - email and password sign-in;
  - `disabledPaths: ["/token"]`;
  - `trustedOrigins` = own URL only;
  - `advanced.ipAddress.ipAddressHeaders: ["cf-connecting-ip"]`;
  - **`rateLimit: { enabled: true, storage: "database" }`**;
  - a `user.create.after` hook that creates the personal company ("<name>'s company", slug `personal-<id>`, creator = admin);
  - a `session.create.before` hook that sets `activeOrganizationId`.
- `src/cimd-fetch.ts` — https only; GET/HEAD only; `redirect: "manual"`; throws on 301/302/303/307/308; passes 304 through.
- `src/pages.ts` — static HTML for /sign-in, /select-company and /consent. Values use `textContent` only. Headers: X-Frame-Options DENY, CSP frame-ancestors 'none', no-store.
- `src/identity.ts`:
  - `resolveIdentity`: `sub` + `org_id` from the token, role from D1 `member` on EVERY request; 403 JSON-RPC (-32003) if there is no company or no membership;
  - `toAuthInfo`, `requireIdentity(ctx)`;
  - `isAccessTokenJwt` (header `typ` must be `at+jwt`), `notAnAccessToken` (401).
- `src/index.ts`:
  - `createMcpHandler(() => createServer({ notesChanged }), { route: "/mcp" })`, created at module level;
  - `/api/auth/*` and `/.well-known/*` go to `auth.handler`;
  - GET pages go to `renderPage`;
  - `/mcp` OPTIONS goes to the handler directly; any other `/mcp` request goes through `requireMcpAuth` (signature, issuer, audience, expiry, `azp`), then the typ check, then `resolveIdentity`, then `handler.fetch(req, { authInfo })`.
- `src/notes.ts` — KV notes. ONE key helper, `ownerPrefix()` → `org:<orgId>:user:<userId>:note:`.
- `src/members.ts` — `listCompanyMembers(orgId)` (D1 JOIN, LIMIT 100).
- `src/server.ts` — the server's tools and prompt:
  - tools `list_notes`, `get_note`, `create_note`, `delete_note` (all per user);
  - `list_company_members` (admin only; a member gets a "403 Forbidden ..." isError);
  - resource `note://{id}`;
  - prompt `summarize_notes`.
- `auth.cli.ts` — config for `npx auth generate`. It uses `node:sqlite` in memory, with dummy values, and shares `createAuth` with the Worker.
- `migrations/0001_better_auth.sql` — 15 tables.
- `migrations/0002_rate_limit.sql` — the `rateLimit` table.
- `vitest.config.ts`:
  - `readD1Migrations` + setup file `test/apply-migrations.ts`;
  - a dummy `BETTER_AUTH_SECRET`;
  - `BETTER_AUTH_URL` `https://example.com`;
  - `testTimeout` and `hookTimeout` 30 s.
- Tests, **57 passing**:
  - `stateless.test.ts`: 21
  - `auth.test.ts`: 8
  - `tenancy.test.ts`: 14
  - `security.test.ts`: 14
- `test/oauth.ts` helpers:
  - the real OAuth flow (`signUpUser`, `registerClient`, `authorize` with picker support, `connect`, `connectNewUser`);
  - `serverAuth`, `createCompany`, `addMember`;
  - `signWithServerKeys` (at+jwt, negative tests only), `signSessionStyleJwt`;
  - `fetchWorker`, which adds a random `cf-connecting-ip`, needed because rate limiting is on.
- `NOTES.md` — sections 1 to 10 are complete; only the defence video link is TODO.

## 4. Lessons and gotchas, so we don't repeat them

- **The `zod/v4` alias** is needed in every step's `wrangler.jsonc`.
- **Better Auth rate limiting is OFF on Workers unless enabled explicitly**: there is no NODE_ENV. Keep `rateLimit: { enabled: true, storage: "database" }`, and every new D1 must get migration 0002.
- **Apply D1 migrations `--remote` BEFORE `npm run deploy`,** or sign-in breaks with a missing table.
- **Better Auth cold start is slow in tests:** keep the 30 s timeouts.
- **Tests that do many sign-ups need a random `cf-connecting-ip`** per client (the `fetchWorker` helper), or they hit 429.
- **A stateless `resources/read` needs the `Mcp-Name` header** set to the resource URI.
- **The token audience is the exact URL.** `127.0.0.1` and `localhost` are different, so use the URL the server names itself with (`BETTER_AUTH_URL`).
- **Test ChatGPT only on the deployed URL.** Its CIMD document fetch can get a bot-check page (403) from `npm run dev`.
- **Chrome `ERR_QUIC_PROTOCOL_ERROR` on authorize** was the client network, not the server, which returned a correct 302.
- **Real Better Auth 1.7.29 access tokens carry `typ: at+jwt`** (proved). `requireMcpAuth` doesn't check `typ` itself, so `src/index.ts` checks it.
- **Both claude.ai and ChatGPT used CIMD.** Their client IDs: `https://claude.ai/oauth/mcp-oauth-client-metadata` and `https://chatgpt.com/oauth/client.json`.
- **Known gaps carried forward:**
  - no DNS pinning in the CIMD fetcher;
  - the `/mcp` 401 and 403 responses have no CORS header;
  - the old tools use bare `inputSchema` shapes, but AGENTS.md wants `z.object(...)`. Fix this when tools are rewritten in step 05;
  - SSO (step 04 prompt 9) was skipped.

## 5. Step 05: where to start (step-05-relational-databases/README.md)

Goal: replace the KV notes with Neon Postgres sales data. D1 stays for auth only. The step teaches 1NF → 2NF → 3NF and has three read-only tools:
- `describe_schema`
- `answer_business_question`: an enum of ten fixed, parameterized questions
- `compare_designs`

README prompts, in order. Do ONE at a time.
1. **Copy step 04 → `step-05-relational-databases/`**, following AGENTS.md "Copying a step". List everything first.
   - **Rename:** step-04 → step-05 everywhere:
     - Worker `learn-mcp-step-05`;
     - `package.json`;
     - the server name in `src/server.ts`;
     - `BETTER_AUTH_URL` = `https://learn-mcp-step-05.hafiznaveedchuhan.workers.dev`.
   - **Skip:** `README.md`, `NOTES.md`, `node_modules/`, `.wrangler/`, `dist/`, `.dev.vars`, `claude.png`, `chatgpt.png`.
   - **New D1 `learn-mcp-step-05-auth`.** The learner runs `npx wrangler d1 create learn-mcp-step-05-auth` and gives Claude the `database_id`. Then apply migrations 0001 and 0002 with `--local`; the learner applies them `--remote` later.
   - **New `.dev.vars`.** The learner creates it from `.dev.vars.example`, with a NEW `BETTER_AUTH_SECRET` from `npx auth secret`, plus `BETTER_AUTH_URL=http://localhost:8787`.
   - **KV decision.** Step 05 prompt 2 REMOVES the KV notes and the `NOTES` binding, so do NOT reuse step 04's KV id. Raise this in the copy plan: either create no KV namespace and drop the `NOTES` binding in prompt 2, or make a temporary `learn-mcp-step-05-notes`. The learner decides.
   - **Dates and checks:** `compatibility_date` = today's date in UTC; `npm install`; `npm run typecheck`; `npm test`.
   - **Free plan limit.** If the account already has 10 D1 databases, stop and show `docs/costs-and-cleanup.md`.
2. **The learner creates Neon first:**
   - a Neon project;
   - a branch `step-05`;
   - a dev branch from it.

   Then, in plan mode: add Neon via node-postgres (`pg`), keep D1 for auth only, replace the KV notes tools and the `NOTES` binding, and add a simple migration runner in the project. Tests run against a real test database (a Neon branch or a local Postgres), not a mock.
3. **Connect to Neon.**
   - The connection string is a Wrangler secret, which the learner runs, plus `.dev.vars`, which the learner writes.
   - Attach an error listener to every `pg` Client.
   - Add an npm script that applies `db/migrations/*.sql` in order and records which ran.
4. **The first migration: `staging.flat_sales`.** A year of realistic sales with repeated customer and product details, and some rows with several products in one cell. Show an update anomaly, an insert anomaly and a delete anomaly with queries.
5. **Normalize to 1NF, 2NF, 3NF**, one form at a time.
   - The tables: `customers`, `categories`, `products`, `orders`, `order_items`.
   - Every row has an `org_id`, and the company is in every key: for example a PK of `(org_id, order_id)`, and FKs that include `org_id`.
   - `unit_price` stays on `order_items`, a copy on purpose.
   - Constraints: NOT NULL, CHECK, UNIQUE.
   - A demo company, plus a seed script that copies the data into the learner's own company.
   - The walkthrough and a Mermaid ER diagram go in `step-05-relational-databases/NOTES.md`.
6. **Three read-only tools**, each scoped to the signed-in company (the company from `requireIdentity`, never from input).
   - `readOnlyHint` on each.
   - `z.object(...)` input and output schemas.
   - Never accept SQL from the model.
7. **Deploy and test.** The learner applies the migrations to a fresh Neon branch, sets the secrets and deploys. Then test prompts in Claude and ChatGPT: explain the schema, three business questions, and "why did the spreadsheet show two cities for one customer".

**Keep in step 05:**
- all the step 04 auth: `/mcp` protection, the role from D1 every request, `list_company_members`, the security fixes;
- the security, tenancy and schema tests adapted to the new tools: the "no tool takes orgId/userId" check stays, and add a cross-company test for the SQL tools (company A can never see company B's rows).

**Step 05 submission checklist (the README):**
- synced fork;
- the code is pushed;
- no secrets: no Neon connection string committed, `.dev.vars.example` only;
- deployed, and the `/mcp` URL works;
- the migrations run cleanly on a fresh Neon branch;
- NOTES.md has the 1NF/2NF/3NF walkthrough and the ER diagram;
- it works in Claude and in ChatGPT;
- `claude.png` and `chatgpt.png`, showing the schema explained and a business question answered;
- NOTES.md starts with the live `/mcp` URL;
- a three-line Reflection at the end of NOTES.md;
- the tag `step-05-done`;
- the form submitted or updated.

Step 05 is not a milestone, so no defence video is needed. The next milestone is step 08.

## 6. End of every step (the learner does this)

1. `npm run typecheck`, then `npm test`: all green.
2. Apply D1 migrations `--remote` (and Neon migrations), then run `wrangler secret put` for any new secret, then `npm run deploy`.
3. Test in claude.ai and in ChatGPT, then save `claude.png` and `chatgpt.png` in the step folder.
4. NOTES.md:
   - first line: the `/mcp` URL;
   - then the four questions and the Reflection.
5. In GitHub Desktop: review the diff, commit, tag `step-NN-done`, push origin, then submit or update the form.
</details>
