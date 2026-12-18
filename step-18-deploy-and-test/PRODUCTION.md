# Production: environments of the Stockroom MCP server (step 18)

Three environments, built from one `cloudflare.config.ts` with modes. Every name comes from `resourceNames()` in `src/environments.ts`, and every id from `RESOURCE_IDS` there, so a name can't drift between the config and the code. `test/config.test.ts` checks that **no resource, id, name or domain is shared** between staging and production.

| | Development | Staging | Production |
| --- | --- | --- | --- |
| How it runs | `npm run dev` (local `cf dev`) | `cf deploy --mode staging` (CI, on `main`) | `cf deploy --mode production` (CI, after approval) |
| Worker | local | `learn-mcp-step-18-staging` | `learn-mcp-step-18` |
| URL | `http://localhost:8787/mcp` | `https://mcp-staging.ibrahimtoppicks.com/mcp` | `https://mcp.ibrahimtoppicks.com/mcp` |
| `workers.dev` | n/a | off | off |
| D1 (sign-in) | local | `learn-mcp-step-18-staging-auth` (`622ac17b-a05c-42ac-adfd-8741c87a584c`) | `learn-mcp-step-18-auth` (`c24717a4-f04a-4a91-a5d7-eb9d4afdce63`) |
| KV (settings) | local | `learn-mcp-step-18-staging-settings` (`c3c34dc9e59e4624ace360644c90dc43`) | `learn-mcp-step-18-settings` (`6cb9f03b3fb64e32a7f0dff2a3ce32ac`) |
| Hyperdrive, shared tier | local string (`.env.local`) | `…-staging-shared` (`eaaf6ca8a1d84320b9ad1fb3b538701c`) | `learn-mcp-step-18-shared` (`8c3a509f1244444d87dbf8358bc9a177`) |
| Hyperdrive, enterprise tier | local string | `…-staging-enterprise` (`6d1d63f4c98e451799b2fe6dd7ef1150`) | `learn-mcp-step-18-enterprise` (`4d027569bf3d45ef9309e9b6abff0f4f`) |
| Neon branch | `step-18-dev` (`br-steep-bird-bde6zzvl`) | `step-18-staging` (`br-little-sun-bd1k3oni`) | `step-18` (`br-mute-base-bdi8ygdc`) |
| Queues | local | `…-staging-order-imports`, `-order-imports-dlq`, `-events`, `-events-dlq` | `learn-mcp-step-18-order-imports`, `-order-imports-dlq`, `-events`, `-events-dlq` |
| Workflow | local | `learn-mcp-step-18-staging-sales-report` | `learn-mcp-step-18-sales-report` |
| Secrets | `.dev.vars` (git-ignored) | Cloudflare secrets of the staging Worker | Cloudflare secrets of the production Worker |

- **Neon project** `learn-mcp-step-18` (`late-block-27415119`, region `aws-us-east-2`, Postgres 18). Every branch is made from `main`. A fifth branch, `step-18-ci` (`br-young-cherry-bd8u5kqi`), holds only the test databases (`stockroom_test`, `stockroom_test_enterprise`) that CI and local tests wipe.
- **Tiers.** Each environment's branch has `neondb` (shared tier, row-level security) and `stockroom_enterprise` (dedicated database), each behind its own Hyperdrive config with query caching off. The Worker reaches Neon only through Hyperdrive and holds no connection string.
- **Secrets** (names only): `BETTER_AUTH_SECRET` and `REQUEST_STATE_KEY`, made fresh for each environment with Node's `crypto`, uploaded once with `--secrets-file`, and the file deleted at once. Staging and production never share a secret, so a token or sealed confirmation from staging is refused by production.
- **Queue consumers** read their environment from the `DEPLOY_ENV` text binding, so staging never consumes production's messages.
- **Companies on production:** ben's company (enterprise tier, used in Claude) and Rosa's company (shared tier, used in ChatGPT), each seeded with sample data (100 orders, 11 products) and its own policies.

## Why separate environments

- **A test never touches a customer.** Staging has its own sign-in database, settings, queues and Neon branch, so a staging test can create orders, imports and reports, and production data stays as it was.
- **The release is proved on the same build.** CI builds once per mode (`cf build --mode …`) and deploys that exact build with `cf deploy --prebuilt`, then smoke-tests the live URL. Staging runs the gate before a person approves production (RELEASE.md).
- **Tokens are bound to one origin.** The OAuth resource is `<origin>/mcp`, so a token issued for staging is not valid for production, and the reverse.
- **Rollback is cheap.** Each deploy is a version; one command sends 100% of traffic back to the last good one (RELEASE.md, section 5, drilled in 5 seconds).

## Lock-in note

The server is tied to Cloudflare where that buys something: Workers, D1, KV, Durable Objects, Queues, Workflows, Hyperdrive and Workers AI. The parts a client cares about are portable: the MCP protocol and MCP Apps widgets (standard), Postgres on Neon (any Postgres works, row-level security included), Better Auth (runs on any Node or edge host), and Zod schemas. Leaving Cloudflare means replacing the bindings behind the tenant module, queues and Workflow, not rewriting the tools.
