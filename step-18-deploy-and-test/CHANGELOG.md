# Changelog

All releases of the Stockroom MCP server (Worker `learn-mcp-step-18`). Versions follow [semantic versioning](https://semver.org/); how to release is in [RELEASE.md](RELEASE.md).

## 1.18.1 (2026-12-18), practice release, rolled back

- Changed only `SERVER_VERSION` (the `stockroom-version` header), to practise a gradual rollout and a rollback.
- 10% at 16:39 UTC, 100% at 16:42 UTC, rolled back to 1.18.0 at 16:43 UTC (RELEASE.md, section 6). Never the live release since.

## 1.18.0 (2026-12-18), live

- **Environments:** separate `staging` and `production` modes in `cloudflare.config.ts`, each with its own D1, KV, queues, Hyperdrive, Neon branch (`step-18-staging`, `step-18`), secrets and custom domain (`mcp-staging.ibrahimtoppicks.com`, `mcp.ibrahimtoppicks.com`); `workers.dev` off. See PRODUCTION.md.
- **Release header:** every response carries `stockroom-version`; the MCP server reports the same version.
- **Smoke test:** `scripts/smoke.ts --target staging|production` (SM-1 to SM-7), with no sign-in needed.
- **CI/CD:** `.github/workflows/step-18.yml`: tests on every push, staging deploy on `main`, staging gate (smoke and eval), production behind a required reviewer.
- **Eval gate:** `scripts/evals.ts --target --min-pass` fails loudly without an API key, never silently passes.
- No tool, input or output changed from step 17, and no migration.

## 1.0.0 (2026-12-18)

- First production deploy of the step 17 server under the step 18 Worker (no release header yet).
