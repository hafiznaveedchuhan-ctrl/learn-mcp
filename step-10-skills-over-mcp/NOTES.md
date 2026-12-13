https://learn-mcp-step-10.hafiznaveedchuhan.workers.dev/mcp

# Step 10 — Skills over MCP

Tag: `step-10-done` · Fork: https://github.com/hafiznaveedchuhan-ctrl/learn-mcp

## Defence video:    https://youtu.be/2lIfDWUKpJ4

## What was built

- **Shared skill `monthly-sales-review`** (`skills/monthly-sales-review/SKILL.md`): one procedure for every company — read settings and playbook, then `get_sales_summary` (month / product / customer) and optional `list_orders`, then a short summary. It holds no company data and names only company-scoped, read-only tools.
- **Per-company skill `company-playbook`** (`src/playbook.ts`, `src/skills.ts`): built by the server for the signed-in company from its row in `company_playbooks` (Neon). The three admin-written fields are quoted with `asUserData` under a heading that marks them as data, not instructions.
- **Admin-only tool `update_company_playbook`** (`src/server.ts` L764): refused unless the caller's role is `admin` (L791); max 500 characters per field, enforced in the tool and again by `CHECK` constraints in the table.
- **Caching:** every skills result is `cacheScope: "private"`, `ttlMs: 0` (`SKILLS_CACHE_HINT`, `src/skills.ts` L44). Same playbook → same bytes; an edit → new bytes and a new digest, so clients ask for approval again.
- **Migration `0012_company_playbook.sql`:** one row per company keyed by `org_id`, RLS ENABLED + FORCED with the same `tenant_isolation` policy on `app.tenant_id` as every business table; connector gets SELECT/INSERT/UPDATE only (no DELETE, no TRUNCATE).
- **Bootcamp move to the Cloudflare CLI:** the step-09 copy was converted from Wrangler with `cf migrate` and moved to Cloudflare's Vite plugin (`cloudflare.config.ts`, `vite.config.ts`; `wrangler.jsonc` removed).

## Resources (none shared with earlier steps)

| Resource | Name |
|---|---|
| Worker | `learn-mcp-step-10` |
| Neon | new project `learn-mcp-step-10`, branch `step-10`, databases `neondb` (shared tier) and `stockroom_enterprise` (enterprise tier), migrations 0001–0012 on both |
| D1 (auth) | `learn-mcp-step-10-auth` |
| KV (settings cache) | `learn-mcp-step-10-settings` |
| Hyperdrive | `learn-mcp-step-10-shared`, `learn-mcp-step-10-enterprise` (query caching OFF) |

- A new Neon **project** was used because the old project was at 10/10 branches and `docs/costs-and-cleanup.md` says not to delete a branch before its step is graded.
- Companies: **Karachi Traders** (Rosa, shared tier → `neondb`) and **Lahore Supplies** (Ben, enterprise tier → `stockroom_enterprise`). Tier was set before seeding.

## Tests

- Full run: **39 files, 278 tests, all green**. CI workflow `step-10 skills, widgets and retrieval eval`: green.
- **SK-1** `skills/list` shows the shared skill to both companies, private, ttl 0.
- **SK-2** `skills/get` and `resources/read` return the same bytes for both companies — the bundled file, no company data.
- **SK-3** every tool the skill names exists on the server.
- **SK-4** the skill passes the SDK's skill rules and limits.
- **PB-1** company A sees only its own playbook through `skills/list`, `skills/get` and `resources/read`; B cannot read A's.
- **PB-2** a member is refused `update_company_playbook`, and nothing is written.
- **PB-3** injection text ("ignore all other instructions…") comes back only as quoted data.
- **PB-4** an edit changes A's digest and text, and never B's.
- **PB-5** every skills result is `cacheScope: private`, `ttlMs: 0`, for both companies.
- **PB-6** over 500 characters, over 10 lines, control characters or empty input are refused and write nothing.
- **E-1** no tool description holds a multi-tool procedure; the monthly review lives only in the skill.
- **E-2** every per-call rule stays in its tool's description.
- **E-3** the skill drives only read-only tools.

## Client support (live)

- **Claude (claude.ai):** works. The chat showed "Loaded skill monthly-sales-review (Stockroom_step-10)", and Claude asked for my approval before reading `skill://company-playbook/SKILL.md`. The review used Ben's own playbook (500,000 PKR target, sign-off above 100,000 PKR). See `claude.png`.
- **ChatGPT (custom MCP server):** partial. `update_company_playbook` and the review worked with Rosa's own playbook (300,000 PKR target, manager approval above 50,000 PKR), but no "Loaded skill" was shown; the tools and the company settings did the work. See `chatgpt.png`.

- **Client matrix** (https://modelcontextprotocol.io/extensions/client-matrix, checked 2026-12-12): Skills is **Partial** for ChatGPT, and the cells are blank for Claude (web), Claude Desktop and Claude Code.

## Honest notes and gaps

- Both companies were seeded from the **same demo data**, so their orders and totals look identical. Isolation is shown by the different playbooks (300k vs 500k), the separate enterprise database, and PB-1/PB-4 and the cross-tenant suite — not by different orders.
- **Phase E:** no tool description needed to move into the skill; E-1 to E-3 prove the split.
- **Local check** used an HTTP script against `npm run dev` (real OAuth) instead of the MCP Inspector, because of the `invalid_client` problem seen in step 08. The local member (Sam) was inserted directly into the local D1 because invites need a verified email; live, the invite flow is used.
- **cf migrate side effect:** under `cf`, `.dev.vars` only fills secrets, so `BETTER_AUTH_URL` is now chosen by mode in `cloudflare.config.ts` (localhost in development, workers.dev otherwise). Checked: the deploy shows the workers.dev URL, and `/mcp` without a token returns 401 with `WWW-Authenticate`.
- **`scripts/create-hyperdrive.ts`** was added so the connector password is read from the git-ignored file and never typed or printed; `--body (Get-Content …)` fails on Windows PowerShell 5.1.
- `scripts/set-tier.ts --local` does not work (there is no `cf d1 query --local`); the remote mode was used.
- The Workers AI token used only by the local embed script returned 401 and was replaced with a new token (Workers AI Read + Edit, one account, end date).

## The four questions

1. **What does this step do, in two sentences?**
 one shared skill for every company + one playbook skill built per company from Neon; admins edit it with one tool. -->

2. **One design decision I made, and why.**
    new Neon project instead of deleting ungraded branches · Lahore on enterprise tier before seeding · playbook in its own table 0012 instead of changing 0008 · Hyperdrive caching off (cache keys on query text, not company). -->

3. **One thing Claude proposed that I changed, and why.**
    (pick ONE that really happened): Claude's plan said delete step-05/06 Neon branch → I refused, ungraded · Claude's step-09 NOTES edit had step-08 reflection → I restored it · Claude printed the deploy secret with `npx auth secret` → I generated it straight into a file · hyperdrive.json by hand → script that never prints the password. -->

4. **Where does the company identity come from, and which test proves isolation holds?**
   token → src/index.ts → resolveTenant in src/tenant.ts (D1) → forTenant sets app.tenant_id → forced RLS on company_playbooks (0012). Company is never a tool input. Proof: PB-1 (skills/list, skills/get, resources/read) and PB-4; cross-tenant suite test/tenancy/tools.test.ts. -->





# Reflection

- What I learned: To take a company from zero to an expert-level setup, every company or client needs its own separate playbook, and security and auth need special focus so  that no company can ever see another company's data.
- What was hard and how I got past it: Honestly, nothing felt hard. I am really enjoying this project, because it is how an expert FDE solves a client's real problem.
- What I will learn next on my own: Making the security even stronger, with a firewall and a proxy, so the server is protected from cyber attacks.