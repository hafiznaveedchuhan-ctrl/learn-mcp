# Release checklist: Stockroom MCP server (step 18)

Production: `https://mcp.ibrahimtoppicks.com/mcp` (Worker `learn-mcp-step-18`).
Staging: `https://mcp-staging.ibrahimtoppicks.com/mcp` (Worker `learn-mcp-step-18-staging`).
Environments, ids and branches: [PRODUCTION.md](PRODUCTION.md). Pipeline: [`.github/workflows/step-18.yml`](../.github/workflows/step-18.yml).

Every HTTP response carries the release in a `stockroom-version` header (`src/version.ts`, added by `withVersion()` in `src/index.ts`), so anyone can see which release is live with a plain request, no sign-in needed:

```bash
curl -s -o /dev/null -D - https://mcp.ibrahimtoppicks.com/mcp | grep -i stockroom-version
```

## 1. Version

- Semantic versioning: `MAJOR.MINOR.PATCH`.
  - **PATCH** (1.18.0 → 1.18.1): a fix with no change to any tool's name, input or output.
  - **MINOR** (1.18 → 1.19): a new tool, resource, widget or optional field. Old clients keep working.
  - **MAJOR** (1 → 2): a tool removed or renamed, a required input added, or an output field removed. Clients and evals must be checked again.
- Set `SERVER_VERSION` in `src/version.ts`. It is also the MCP server's own version.
- Add an entry at the top of [CHANGELOG.md](CHANGELOG.md): what changed, any migration, any tool contract change.
- Give the Cloudflare version the same tag (`--tag v1.x.y`), so the deployment list and the header agree.

## 2. Before the release (gates)

All must be true. A failed gate stops the release; it is never skipped to "save time".

- [ ] **CI `test` job green** on the commit: architecture check, typecheck, the full suite on Neon branch `step-18-ci` (cross-tenant suite included), and a dry-run build of both modes.
- [ ] **Migrations** (if any) applied by hand with the owner's string, to `step-18-staging` first, then `step-18`, with `migrate-all` so every tenant database (shared and dedicated) gets them. Migrations stay backward compatible with the release still running (add first, remove one release later), so a rollback never meets a schema it can't read.
- [ ] **Staging deploy** (`deploy-staging` job: `cf build --mode staging` once, `cf deploy --prebuilt`).
- [ ] **Staging gate** (`staging-gate` job): `node scripts/smoke.ts --target staging` passes 7/7, and the automated eval (`scripts/evals.ts --target staging --min-pass 0.9`) passes. Without an `ANTHROPIC_API_KEY` the gate fails loudly; then the release only goes on through a manual run with `skip_eval_reason`, and the manual cross-client pass in [TEST-PLAN.md](TEST-PLAN.md) (and step 17's `evals/results-*.md`) is the gate.
- [ ] **Human approval** on the GitHub environment `production` (required reviewer).

## 3. Gradual rollout

For a normal release, CI deploys the approved build to production at 100% (`cf deploy --prebuilt`), then runs the production smoke test. For a risky release, roll it out in steps instead:

```bash
# Upload the new version WITHOUT sending it traffic
npx cf workers versions create --mode production --tag v1.x.y --message "v1.x.y: <what>"

# Send 10% of requests to it, 90% stay on the current version
npx cf workers deployments create --worker learn-mcp-step-18 --strategy percentage \
  --versions '[{"version_id":"<new>","percentage":10},{"version_id":"<current>","percentage":90}]'

# Watch (section 4) for 15 to 30 minutes, then 50%, then 100%
npx cf workers deployments create --worker learn-mcp-step-18 --strategy percentage \
  --versions '[{"version_id":"<new>","percentage":100}]'
```

Check the split with a sample of the header (for example 40 requests: about 4 should show the new version at 10%).

Note: the split is per request, not per user. The server is stateless (no data in Worker memory, protocol sessions removed in the 2026-07-28 spec), so one user can meet both versions in one chat without harm, as long as the two versions share the same tool contract. A MAJOR release is never split: deploy it at 100% after its own gate.

## 4. What to watch after each release

For the first 30 minutes (Cloudflare dashboard → Workers & Pages → `learn-mcp-step-18` → Observability and Metrics; details in [OBSERVABILITY.md](OBSERVABILITY.md)):

| Signal | Where | Roll back if |
| --- | --- | --- |
| `stockroom-version` header | `curl` sample | the expected version is not served |
| Smoke test | `node scripts/smoke.ts --target production` | any SM check fails |
| Error rate | Metrics: errors / requests | above the previous release's rate (it is near 0) |
| Tool failures | logs, filter `audit = tool_call` and `outcome = error`, group by `tool` | one tool starts failing that did not before |
| Wall time (p95) | Metrics: wall time, and `ms` on the tool-call log line | clearly higher than before the release |
| Tenant log lines | logs, filter `org:` | any "tenant mismatch" or refused cross-company access line |
| Queues and Workflows | the queue pages (backlog, `-dlq`) and Workflow runs | a growing dead-letter queue or failing runs |

Then one manual prompt in Claude and one in ChatGPT (TEST-PLAN.md, prompt 1).

## 5. Rollback

One command, back to the last good version. It changes only which code runs; data, secrets and bindings stay.

```bash
npx cf workers deployments list --worker learn-mcp-step-18      # find the last good version id
npx cf workers deployments create --worker learn-mcp-step-18 --strategy percentage \
  --versions '[{"version_id":"<last good>","percentage":100}]'
```

Then: sample the header (all should show the old version), run the production smoke test, note the times in the CHANGELOG, and fix forward on a new PATCH version through the normal gates. Never roll back past a migration the old code can't read (see the migration rule in section 2).

## 6. Practice rollback (done 2026-12-18, UTC)

| Time (UTC) | Deployment | Traffic | Check |
| --- | --- | --- | --- |
| 14:15:13 | `aa7a916c-6071-42ef-98a6-825c22e9d995` | 100% `8eb65835…` (first deploy, 1.0.0, no header) | |
| 16:36:57 | `95ca5715-6b75-42e7-acc9-26d3eb56418a` | 100% **v1.18.0** `562bf38f-9c46-458c-9f04-dc507f6810be` | header `1.18.0` |
| 16:39:12 | `606b1206-3182-4d67-a3b3-2dfdcbf72890` | 10% **v1.18.1** `699c4e2f-e222-4573-b742-43e31ad10995` / 90% v1.18.0 | 40 requests: 35 × `1.18.0`, 5 × `1.18.1` |
| 16:42:10 | `cc8bda48-4730-4562-b802-43e1f9170147` | 100% v1.18.1 | 20 / 20 `1.18.1`, smoke 7/7 |
| 16:43:06 | `26ad3c89-d110-4cc2-afea-c8a56eb5d735` | **rollback**: 100% v1.18.0 | 20 / 20 `1.18.0`, smoke 7/7 |

The rollback command started at 16:43:01 and returned at 16:43:06: about **5 seconds** from decision to the old version serving. v1.18.1 changed only `SERVER_VERSION`, so the drill was safe; it proved the steps, the header and the smoke test, not a real bug. After the drill `src/version.ts` was set back to `1.18.0`, so the committed code matches what production runs.
