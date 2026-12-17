# Architecture: the boundaries every change must stay inside

From here on coding agents write most of the changes to this server, and nobody reads every line. So instead of reviewing every line, I govern the **shape** of the server: a few boundaries that keep tenant isolation, secrets and safety in one place each, where they are tested. `scripts/check-architecture.sh` checks them on every change (`npm run check:architecture`, and in CI), and fails with the rule, the file and the line.

**Changing a rule.** A rule and the code it governs never change in the same change. First change this file and the check in their own commit, with the reason; then change the code.

## The shape of a request

```
client ── /mcp ──> src/index.ts (token check, scopes)
                     └─ src/server.ts: tools ── audited() (src/audit.ts: log line + audit row)
                          ├─ forTenant() ── src/tenant.ts ── withDb() ── src/db.ts ── pg ── Hyperdrive ── Neon
                          ├─ userStateFor() ── src/user-state-client.ts ── UserState Durable Object
                          ├─ queue.send ── consumers (src/import-consumer.ts, src/event-consumer.ts) ── forTenant()
                          └─ workflow.create ── src/report-workflow.ts ── forTenant()
```

## The rules

| # | Rule | Why | Allowed files |
| --- | --- | --- | --- |
| **R1** | Only `src/db.ts` imports the database driver (`pg`), and only `src/tenant.ts` calls `withDb()`. Tools reach the database only through `forTenant()`. | Every query then runs inside a transaction with the company set for row-level security. A tool with its own connection would skip it. | `src/db.ts` (pg), `src/tenant.ts` (withDb) |
| **R2** | Only `src/tenant.ts` opens, commits or rolls back a transaction, or sets the tenant (`set_config`). | One place sets `app.tenant_id`, from the verified token, per transaction. | `src/tenant.ts` |
| **R3** | Only `src/user-state-client.ts` names a Durable Object (`idFromName`, `getByName`, `idFromString`, `newUniqueId`). | Its name is always `org:<orgId>:user:<userId>` from the verified context, never from tool input. | `src/user-state-client.ts` |
| **R4** | Only the auth and confirmation modules read the secrets `BETTER_AUTH_SECRET` and `REQUEST_STATE_KEY`. | Fewer places that can leak or log a secret. | `src/auth.ts`, `src/auth-instance.ts`, `src/confirm.ts` |
| **R5** | Only `src/tracing.ts` uses the Workers tracing API directly. | Span attributes stay ids, names and counts, checked in one place. | `src/tracing.ts` |
| **R6** | Widgets never write raw HTML or run strings as code (`innerHTML`, `outerHTML`, `insertAdjacentHTML`, `dangerouslySetInnerHTML`, `eval`, `new Function`). | Tool results hold customer text, which could carry injected markup. | none |

Rules the check script doesn't cover, because tests cover them better:

- No tool takes a company or user id as input: `test/registry.test.ts` (RG-3).
- Every tool has a scope and matching annotations: `test/registry.test.ts` (RG-1, RG-2), `test/scopes.test.ts`.
- No cross-company read or write: `test/tenancy/*`.

## What the check can't catch

It matches text, so it misses a driver loaded under another name, a re-export through a second file, a secret read with a computed name (`env[name]`), and any mistake made inside an allowed file. Those still need the tests and a human look at diffs that touch the allowed files.
