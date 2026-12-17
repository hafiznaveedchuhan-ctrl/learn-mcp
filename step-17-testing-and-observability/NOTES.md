https://learn-mcp-step-17.hafiznaveedchuhan.workers.dev/mcp

# Step 17 notes: Testing, Evals and Observability

Live server: https://learn-mcp-step-17.hafiznaveedchuhan.workers.dev/mcp (not deployed yet)
Route: On my own
Hours: in class 0 · at home ___ · total ___
Defence video: not needed (step 17 is not a milestone; the next one is step 18)

## What I built and how to run it

_To write at the end._

### Resources (none shared with earlier steps)

- Worker `learn-mcp-step-17`; Workflow `learn-mcp-step-17-sales-report`
- D1 `learn-mcp-step-17-auth` (`f5827511-9cf5-4504-8286-aa90cd8f0306`), migrations 0001 to 0003 applied locally and remotely; KV `learn-mcp-step-17-settings` (`666e21b6874a4b0ea23b0f72f0bffbf5`)
- Queues `learn-mcp-step-17-order-imports`, `-order-imports-dlq`, `-events`, `-events-dlq`
- Neon branch `step-17` (`br-wild-resonance-bdl1nivb`, from step-16), migrations 0001 to 0018 on `neondb` and `stockroom_enterprise`; CI branch `step-17-ci` with `stockroom_test` and `stockroom_test_enterprise`
- Hyperdrive `learn-mcp-step-17-shared` (`0a331fc670c34520a3df708d2afd8e67`), `learn-mcp-step-17-enterprise` (`e731259452cf4b66b8a276dffadd5c23`), caching off
- `compatibilityDate` stays `2026-12-04`, the newest date the test runtime (`@cloudflare/vitest-plugin` 1.10.0) supports (comment in `cloudflare.config.ts`)

## Test plan

What the server needs tested, and which file tests it today. All files are in `test/` and run in the Workers runtime (`@cloudflare/vitest-plugin`) against a Neon test branch.

| Part | What must hold | Tested by today | Gap to close in step 17 |
| --- | --- | --- | --- |
| 28 tools: behaviour | Each tool returns the right data, refuses bad input with a clear error | `sales`, `list-orders`, `create-order`, `draft-tools`, `company`, `search`, `add-policy`, `import-tool`, `report-tools`, `events`, `data-matrix` | none found: every tool is named in at least one behaviour test and in `tenancy/tools` |
| 28 tools: registry | Every tool has a scope, correct annotations (`readOnlyHint`, `destructiveHint`), a strict input schema, and no `orgId`/`userId` input | scopes only (`scopes.test.ts`); strict schemas for some (`validation.test.ts`) | `test/registry.test.ts`: one test over `tools/list` for all four rules |
| Auth and scopes | No token: 401; missing scope: 403 `insufficient_scope`; role re-checked in D1 on every call | `auth`, `tokens`, `scopes`, `roles`, `security` | none |
| Confirmations | Sealed `requestState` bound to company, user, tool and args; expiry; two-call fallback | `confirm` | none |
| Tenancy | No read or write crosses a company, on any surface, in the foreground or background | `tenancy/*` (9 files), `leaks`, `tenant-context`, `router` | none (stays green on every change) |
| Widgets (4) | Each `ui://` page builds, is linked from its tool, and gets a small payload | `widgets-build`, `widgets-descriptions`, `widgets-orders`, `widgets-sales`, `widgets-order-form`, `widgets-payload` | none |
| Skills and resources | Shared and per-company skills served only to that company, cached private | `skills-shared`, `skills-playbook`, `skills-boundary`, `tenancy/surfaces` | none |
| UserState Durable Object | Draft and rate-limit state per `org:<org>:user:<user>` | `user-state`, `draft-tools`, `limits` | none |
| 2 queue consumers | Imports and events are idempotent, re-check authority, dead-letter after retries | `import-consumer`, `events`, `tenancy/import-authority`, `tenancy/events` | trace context in the message (Phase 5) |
| Workflow and tasks | Report steps, wait for approval, status, cancel, authority mid-run | `report-workflow`, `report-tasks`, `task-state`, `tenancy/report-authority`, `tenancy/task-isolation` | trace context in the Workflow params (Phase 5) |
| Security | Injection kept inside «», secrets never in logs or answers, audit row per write | `injection`, `secrets`, `audit` | `test/logging.test.ts`: the log line's fields, including the new `error_type`, and nothing secret or personal |
| Search by meaning | Cites or abstains; retrieval question set | `search`, `pgvector`, `retrieval-eval`, `embed` | none |
| Model behaviour | The model picks the right tool, arguments and widget | nothing (tests can't see this) | `evals/`: 30 cases, `npm run evals`, manual pass in both clients |
| Architecture | Only the tenant module opens a transaction; tools never import the driver | nothing | `ARCHITECTURE.md` + `scripts/check-architecture.sh` in CI |

**What each layer catches that the others don't.**

- **Unit tests** (no database: registry, logging, request-state sealing) catch a broken rule in seconds, on every save.
- **Integration tests over MCP** (most files above) catch what only shows when the real Worker, D1, Neon, the Durable Object, queues and the Workflow run together, such as a missing `set_config` or a consumer that skips the authority check.
- **Evals** catch a reworded description that makes the model choose another tool. All tests still pass when that happens.
- **The architecture check** catches a change that crosses a boundary even when every test passes, for example a tool that opens its own database connection.
- **Logs and traces** catch what nobody predicted, after it happens in production.

## Evals

The automated run needs Claude API credits, which this fork doesn't have. I followed the zero-cost route (step checklist and The Quratulain Zero-Cost AI Workflow): `npm run evals` is written (`scripts/evals.ts`, two parts) and stops with a clear message without a key, and a complete manual pass of all 30 prompts in Claude and ChatGPT replaces it (`evals/results-claude.md`, `evals/results-chatgpt.md`).

The eval token comes from the MCP Inspector's Quick OAuth Flow (`evals/README.md`), so I didn't write a separate token script.

_Results and the tool-set review: to write after the manual pass._

## Architecture check

`ARCHITECTURE.md` has six rules (R1 to R6); `scripts/check-architecture.sh` (`npm run check:architecture`) checks them and runs in CI. To prove it works, I added `import pg from "pg";` at the top of `src/orders.ts`, ran the check, and undid the change:

```text
R1 violated: src/orders.ts:1: only src/db.ts may import the database driver (pg); use forTenant() from src/tenant.ts
    import pg from "pg";
check-architecture: 1 violation(s). See ARCHITECTURE.md; change a rule in its own commit, never with the code it governs.
exit=1
```

After the undo: `check-architecture: R1 to R6 hold.`

## Practice

Practice:

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
