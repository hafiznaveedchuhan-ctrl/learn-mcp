# Check of step-20-billing-and-distribution before commit

Checked on 2026-12-19 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). The leads in part 2 are Claude's reading: check each quote yourself before you act on it.

**Where it ran:** the Code tab, with `--live`, without `--run` (the full suite takes about 50 minutes locally; CI ran it instead). The checker's `selftest` passed 35 of 38: the 3 failures are its typecheck runner and its report seal, so treat the seal line in `step-check.md` with care.

## 1. What the code found

20 exceptions. For each, the likely cause (Claude's guess, checked against the files):

- [ ] **"no `Hours:` line with numbers"**. NOTES.md has `Live server:` and `Route:` but no `Hours:` line (template: `docs/notes-template.md` line 10). A real gap in the layout.
- [ ] **"no `Practice:` line"**. NOTES.md has `## Practice` with nothing under it. Not graded; the template wants a `Practice: …` line from the practice-questions skill.
- [ ] **12 "Secrets" lines**. 9 are in `.dev.vars`, `.env.connector-step-20`, `.env.dev`, `.env.local`, `.env.step-20`, `.env.stripe` and `.env.test`: all git-ignored and untracked (`git ls-files`), so not committed. The 3 tracked ones are placeholders: `auth.cli.ts` line 25 `"schema-generation-only-not-a-real-secret"`, `vitest.config.ts` lines 72 and 73 `"sk_test_fake_key_for_tests_only"` and a `whsec_test_only_…` string. Still: the real Stripe test key was pasted in a chat, so rotate it.
- [ ] **"still names learn-mcp-step-18"**. `cloudflare.config.ts` line 119 is a comment: "branch step-20 in the Neon project learn-mcp-step-18". That is the Neon **project** name, which holds every step's branch; the Worker and every resource are step 20. Likely a false alarm.
- [ ] **"a schema has an ID field … `src/outbox.ts` line 36 (`orgId`) … (`userId`)"**. It is `eventMessageSchema`, the queue message's tenant envelope ("only the id and the tenant envelope, never the payload"), not a tool input. AGENTS.md requires this envelope. Likely a false alarm.
- [ ] **"a migration grants BYPASSRLS"**. Every match is a comment or `NOBYPASSRLS` (`0005_connector_role.sql` line 27 `CREATE ROLE stockroom_connector … NOBYPASSRLS`; `0019_billing.sql` line 27 is a comment about the owner). Likely a false alarm; `test/roles.test.ts` checks `rolbypassrls`.
- [ ] **"it answered HTTP 403, not 401"** and **"no `resource_metadata`"**. The checker calls with Python's user agent, and Cloudflare blocks that before the Worker (`error code: 1010`). With curl: `HTTP/1.1 401 Unauthorized` and `WWW-Authenticate: Bearer resource_metadata="https://learn-mcp-step-20.hafiznaveedchuhan.workers.dev/.well-known/oauth-protected-resource/mcp"`. Claude and ChatGPT both signed in (screenshots). Likely not the server.

## 2. Claude's review: leads to check yourself

- [ ] **Fork synced.** Can't tell from the files: check GitHub's "Sync fork".
- [x] **Code pushed.** Commits `9a27a76`, `85da2df`, `329a5ae` on `origin/main`; tags `step-20-done`, `-v2`, `-v3` pushed.
- [x] **No secrets committed.** See part 1: only placeholders are tracked.
- [x] **Deployed, `/mcp` works.** 401 with resource metadata (curl above); tools used in Claude and ChatGPT.
- [x] **Test mode, signatures verified.** NOTES: "`stripeClient()` refuses any key that isn't `sk_test_`"; BL-6.
- [x] **Billing tests.** BL-1 to BL-12 in `test/billing.test.ts`; CI run on `9a27a76`: **completed success** (the full suite). **Lead:** NOTES.md's "Tests" section doesn't say CI passed. Add the one line: it is the strongest proof you have that the whole suite is green.
- [x] **URL-mode elicitation or link fallback; costly action confirms.** BL-2 and BL-12; live, ChatGPT got the link fallback (`chatgpt-upgrade.png`). The URL-mode path is proven only by BL-2, not live: say so if asked.
- [x] **DISTRIBUTION.md.** Present.
- [x] **Tenant isolation.** NOTES "Tenant isolation" section, BL-3 and BL-8.
- [x] **Works in Claude.** `claude.png`: "1 of 300 units used", `get_my_plan` widget.
- [x] **Works in ChatGPT.** `chatgpt-free-plan.png` → `chatgpt.png` "Team plan, 0 of 5,000".
- [ ] **Screenshots show a usage limit being reached and get_my_plan after an upgrade in Claude and ChatGPT.** The biggest gap against the checklist's words. No screenshot shows a limit reached, and Claude shows Free, not an upgraded plan. NOTES explains the limit ("Production has no way to pre-fill usage, on purpose") and points to BL-7 and BL-11. A grader may still mark this item partial.
- [x] **NOTES.md starts with the `/mcp` URL.** Line 1.
- [x] **Reflection last, three lines.** Present and specific (19 failures, the Stripe event log). The checklist says "in your own words": read it and make each line yours.
- [x] **Tagged and pushed.** Yes.
- [ ] **Form.** Can't tell: you are doing it now.

Other leads:

- [ ] **The CI file's header still says "Step 19".** Quote: "# Step 19: the full test suite …" (`.github/workflows/step-20-tests.yml` line 1). Only a comment, but a grader reads it.

## 3. Not checked

The full suite locally (CI ran it: success on `9a27a76`; the runs for `329a5ae` were still in progress); the deployed Stripe secrets (only proven by the live upgrade working); the defence video (step 20 isn't a milestone, so none is needed).

## 4. Your decisions

- [ ] Do you upgrade in Claude too (same test card) and take a second `claude.png`, so the screenshot item matches the checklist word for word? Or do you rely on the NOTES explanation?
- [ ] Add the `Hours:` line (your real hours) and, if you run the practice questions, the `Practice:` line.
- [ ] Add one line under "Tests": "CI `step-20-tests.yml` on `9a27a76`: completed success (full suite)".
