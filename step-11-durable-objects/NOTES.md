https://learn-mcp-step-11.hafiznaveedchuhan.workers.dev/mcp

# Step 11 — Durable Objects

## What was built
- `UserState` Durable Object with SQLite storage: one object per user per company, named `org:<orgId>:user:<userId>` with step 7's `tenantObjectName`. The ids come only from the verified token, never from tool input.
- Four new tools: `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft` (21 tools in total, 9 of them write tools).
- `submit_draft` reuses the `create_order` logic. The draft is cleared only after the order is saved, and a retry does not create a second order.
- Rate limit: 20 write-tool calls per user per minute, checked first. The error says when to retry.
- An alarm clears any draft left untouched for 24 hours.
- Migration `0013_order_source_draft.sql` on both tenant databases.
- The object is reached through `ctx.exports.UserState`, not a declared binding (README prompt 3 says "binding"). The installed `cf` types recommend this form.

## Resources (none shared with earlier steps)
| Resource | Name / id |
|---|---|
| Worker | `learn-mcp-step-11` |
| D1 (auth) | `learn-mcp-step-11-auth` (ad870162-a3dc-4771-b2f0-ba1b1f58d99c) |
| KV (settings cache) | `learn-mcp-step-11-settings` (d299742f8f25408f9499d6055d265229) |
| Neon branch | `step-11` from `step-10`, project `learn-mcp-step-10`, migrations 0001–0013 on `neondb` + `stockroom_enterprise` |
| Hyperdrive shared | `learn-mcp-step-11-shared` (9d913960f723462cbbe7bce5bcd2a959), caching off |
| Hyperdrive enterprise | `learn-mcp-step-11-enterprise` (7b8a86ef02844914a3f4d3bb26e4e27b), caching off |
| Durable Object | `learn-mcp-step-11_UserState`, SQLite |

- `compatibilityDate` is `2026-12-04`, not the creation day (2026-12-16) that AGENTS.md asks for. The test runtime (workerd 1.20261127.1 via @cloudflare/vitest-plugin 1.10.0) rejects any later date. We tested this by running both workerd binaries. The deploy runtime accepts dates up to 2026-12-22.
- The account was upgraded to Workers Paid ($5/month, budget alert on). The free plan's limit of 10 Hyperdrive configs was full. I did not delete an earlier step's config, because those steps are not graded yet.

## Tests
- Full suite: **41/41 files, 289/289 tests passed**, including the cross-tenant suite in `test/tenancy/`.
- U-1: the same userId in two companies gets two different objects.
- U-2: 25 truly simultaneous write calls → exactly 20 allowed.
- `test/sales.test.ts` updated to 21 tools and 9 write tools.

## Client support (live)
- **ChatGPT** (Rosa, shared tier): draft built over several messages, an order submitted (SO-2026-0101), rate limit hit: 20 calls succeeded, 5 rejected with a retry time. See `chatgpt.png`.
- **Claude** (Ben, enterprise tier): connected, playbook updated (500,000 PKR target), draft started with `add_to_draft`. Rerun in claude.ai on 2026-12-22: a draft built over three messages (4 Basmati Rice 5kg, then 2 Cooking Oil 5L) and submitted as **SO-2026-0101**, total 12,300 (7,400 + 4,900). Then 25 `add_to_draft` calls in a row: **20 succeeded, 5 refused** (calls 21 to 25) with "Rate limit reached: at most 20 write calls per user per 60 seconds. Try again in 23 second(s) … add_to_draft changed nothing." See the lower half of `claude.png` and [claude-2-submit-ratelimit.png](claude-2-submit-ratelimit.png).
- Both hosts show order number SO-2026-0101 because they are two different companies: Ben's enterprise company has its own dedicated database and Rosa's company is on the shared tier, so neither sees the other's order.

## Honest notes and gaps
- No tool sets a draft's customer on its own. The customer is set only with `add_to_draft`, so in ChatGPT the draft had to be cleared and rebuilt to attach Lahore Mart.
- The ChatGPT order SO-2026-0101 came from a one-line draft; the multi-message draft submit is shown in Claude (above). The Claude rate-limit run left 20 test lines in Ben's draft, which expires on its own after 24 hours untouched.
- During the ChatGPT rate-limit test, the client also hit its own limit ("Code Mode exceeded the maximum number of tool calls"). The server's rejections are shown in the result table.
- `scripts/create-hyperdrive.ts` always created both configs. Claude added an `--only <name>` flag so only the missing enterprise config was created, with no duplicate.
- Migration 0013 was also applied to the shared dev branch (`step-08-dev`). It only adds a column.
- The full test run takes about 17–22 minutes. One run hung for about 13 minutes because a stopped test process was still holding database locks, not because of Neon. Step 10's Neon timeouts did not recur.
- Claude Code slipped into auto mode twice during the build. I caught it and switched back to manual approval.

## The four questions
1. **What does this step do, in two sentences?**
   Each user gets one `UserState` Durable Object per company, holding a draft order and an exact rate limit (20 write calls per minute). `submit_draft` turns the draft into one order in Neon, and a retry never creates a second order (unique index on `(org_id, source_draft_id)`, migration 0013).

2. **One design decision I made, and why.**
   The rate limit lives in the Durable Object, not in KV. An object handles one request at a time, so the count is exact; KV can be up to a minute stale and Cloudflare's rate-limit binding counts per location. U-2 proves it: 25 simultaneous calls, exactly 20 allowed.

3. **One thing Claude proposed that I changed, and why.**
   Claude offered me the deploy commands while the full test run was still going. I refused: deploying before the tests are green can put broken code live. I deployed only after 41/41 files and 289/289 tests passed.

4. **Where does the company identity come from, and which test proves isolation holds?**
   From the verified token: `resolveTenant` re-checks membership in D1 and gives `orgId` and `userId`, then `tenantObjectName` builds `org:<orgId>:user:<userId>` for `idFromName`. No tool input names a company or user. Proof: U-1 (the same userId in two companies gets two objects), D-5, and the `test/tenancy/` suite.

# Reflection

- What I learned: A Durable Object gives each user exact state right next to a stateless MCP server. Because it handles one request at a time, a rate limit is exact, which KV can't promise, and because the state belongs to the user and company, not to the chat, a draft survives across messages, chats and clients.
- What was hard and how I got past it: The free plan's 10 Hyperdrive configs were full when I created the enterprise config. I checked read-only which step used each config, did not delete step 06's because it isn't graded yet, upgraded to Workers Paid, and created only the missing config with an `--only` flag. A full test run also hung for 13 minutes. It was a leftover test process holding database locks. I stopped it, reran, and got 289/289.
- What I will learn next on my own: Cloudflare Queues for background work (step 12), and how to load-test a Durable Object rate limit with many users at once.
