# Check of step-18-deploy-and-test before commit

Checked on 2026-12-18 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). The leads in part 2 are Claude's reading: check each quote yourself before you act on it.

**Where it ran:** Code tab, `stepcheck --live` **without `--run`** (a full test run was already in progress, and only one may run at a time). The checker's `selftest` passed 35 of 38: the three failures are "--run reports a passing typecheck", "a saved report carries a valid seal" and "a review below the seal doesn't count as an edit". None of them is a check this report relies on (files, NOTES.md, secrets, rules, live), but read the seal line of `step-check.md` with that in mind.

## 1. What the code found

18 exceptions:

- [ ] **"NOTES.md: no `Practice:` line: step 22's scorer reads it (not graded)"**. `NOTES.md` has `Practice:` with no answers yet; fill it after answering the 15 questions without AI.
- [ ] **"Git: no package-lock.json committed: pin versions"**. Nothing in step 18 is committed yet; `package-lock.json` is in the folder and will be committed with the step.
- [ ] **"Secrets: looks like a Postgres connection string with a password"** (×11). Likely the local env files: `.env.connector-step-18`, `.env.connector-step-18-staging`, `.env.dev`, `.env.local`, `.env.neon-main`, `.env.step-18`, `.env.step-18-staging`, `.env.test`. `git check-ignore` says **every one is ignored**, so none will be committed. Nothing to rotate unless one was ever pushed.
- [ ] **"Secrets: looks like a secret assigned in code or config"** (`auth.cli.ts`, line 25, `BETTER_AUTH_SECRET`). Likely a placeholder for the Better Auth CLI only (schema generation with `new DatabaseSync(":memory:")`, `BETTER_AUTH_URL: "http://localhost:8787"`); the same line is already committed in step 17. Confirm by eye that it is not a deployed secret.
- [ ] **"a schema has an ID field … `src\outbox.ts` line 36 (`orgId`) … (`userId`) (fine only if it isn't a tool's input)"**. Likely the tenant envelope of a queue message: "An event the queue carries: only the id and the tenant envelope, never the payload." (`src/outbox.ts`, line 35). Built by the server, not a tool input; `RG-3` in `test/registry.test.ts` covers tool inputs.
- [ ] **"a migration grants BYPASSRLS"**. Likely the word in comments; the role itself is `CREATE ROLE stockroom_connector LOGIN NOSUPERUSER … NOBYPASSRLS;` (`db/migrations/0005_connector_role.sql`, line 27).
- [ ] **"it answered HTTP 403, not 401"** and **"no `resource_metadata` … in the WWW-Authenticate header"**. Same as step 17: Cloudflare's bot protection answers the checker's script with 403 before the Worker runs. The step's own smoke test (Node `fetch`) got **401** with `resource_metadata` on the same origin (SM-1, SM-2) at 16:43 UTC today, and Claude and ChatGPT both signed in.

## 2. Claude's review: leads to check yourself

- [ ] **Fork synced.** Can't tell from the files: check GitHub Desktop / github.com shows no "commits behind".
- [ ] **All code in the step folder and pushed.** Not pushed yet (step folder untracked). Push after commit.
- [ ] **No secrets committed.** Evidence: every flagged env file is git-ignored (part 1). `.dev.vars.example` and `.env.example` hold placeholders.
- [ ] **Deployed, `/mcp` works.** Evidence: NOTES.md line 1 "https://mcp.ibrahimtoppicks.com/mcp"; smoke 7/7 after the rollback.
- [ ] **Tenant isolation against staging before each release, nothing shared.** Evidence: NOTES.md "Tenant isolation" and `test/config.test.ts` CF-1 to CF-5. Lead: the cross-tenant suite runs in CI's `test` job on `step-18-ci`, which every deploy job needs, not against the staging Worker itself. NOTES.md says this plainly; decide if that matches the checklist's wording for you.
- [ ] **Works in claude.ai or Claude Desktop.** Evidence: TEST-PLAN.md, claude.ai 10 of 10. Desktop failing, recorded.
- [ ] **Works in ChatGPT.** Evidence: TEST-PLAN.md, 10 of 10 rows.
- [ ] **Defence video link in NOTES.** Evidence: "https://youtu.be/vsmOmF06Uyo" (NOTES.md, line 7).
- [ ] **`claude.png` and `chatgpt.png`, private parts cropped.** Both present. Lead: `chatgpt.png` shows your ChatGPT sidebar with other chat titles ("Trading-Bot-Progress-Handoff", "Research Samjhao" and others). Crop it if you don't want those seen.
- [ ] **NOTES.md starts with the live URL.** Evidence: line 1.
- [ ] **Reflection, three lines in your own words.** Missing: the three lines are placeholders `_in my own words_`.
- [ ] **Tag `step-18-done` pushed.** Not yet.
- [ ] **Form submitted/updated.** Can't tell from the files.

Other leads:

- [ ] **Full test result.** NOTES.md "Test results" says "_running, result to be added_". Fill it from the run.
- [ ] **Hours.** NOTES.md says "about 8"; confirm the real number.

## 3. Not checked

The test suite and typecheck through the checker (run separately), the deployed secrets, ChatGPT and Claude sessions, the defence video's content, the first CI run (happens on push).

## 4. Your decisions

- [ ] Whether the cross-tenant suite in CI (on `step-18-ci`, required before every deploy) is enough for "passes against staging", or whether to also run it against the staging Worker; record the decision in NOTES.md.
- [ ] Whether to crop `chatgpt.png`.
- [ ] Your Reflection lines, Practice answers and Hours.
