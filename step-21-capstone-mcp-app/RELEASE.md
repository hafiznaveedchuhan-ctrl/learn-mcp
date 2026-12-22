# Step 21 release and recovery

**Staging only.** D1 and Neon are provisioned and migrated. Do not repeat the creation or migration steps on these resources. The Worker is published on staging only. See VERIFICATION.md for the tested version. Use synthetic data only. The deployment scripts validate configuration. A build with placeholder IDs does not verify any remote resource.

## Provisioning reference for fresh environments

1. Inspect quotas and costs. Use the bootcamp account only. Create dedicated learn-mcp-step-21-staging and learn-mcp-step-21 Workers with separate D1 databases named after each Worker plus -auth. Do not change earlier resources. Use separate Neon branches step-21-test, step-21-dev, step-21-staging and step-21 in a clean inventory project. Never clone production customer data into tests.
2. Run D1 migrations locally first using cf d1 migrations apply with the database ID, --dir migrations and --local. After inspection, apply to the named environment by its own database ID. Verify the member, organization and tenant tables. The agent runs routine CLI commands.
3. In an ignored .env.inventory file provide INVENTORY_BRANCH, INVENTORY_EXPECTED_HOST and INVENTORY_OWNER_URL for the selected direct Neon endpoint. Verify the endpoint in Neon independently. Run npm run db:migrate once per empty database. Create a separate login with no owner privileges or BYPASSRLS and grant inventory_runtime to it. Verify the effective privileges and RLS in the target. Never bind the owner login.
4. Create a separate Hyperdrive configuration per branch with query caching disabled. The learner enters the database password privately in the terminal. Use a different runtime login per environment. Keep the development connection string in the local process environment only. Never paste credentials into chat.
5. Supply STAGING_D1_ID, STAGING_HD_ID, PROD_D1_ID and PROD_HD_ID as deployment environment variables. Check the workers.dev subdomain matches the intended account. Store independent BETTER_AUTH_SECRET and REQUEST_STATE_KEY values per Worker via secure Cloudflare prompts. Use at least 32 random bytes for each key. Configure bootstrap secrets for the intended Worker before testing sign-in. Never put values into examples or workflow files.
6. Create fictional manager and staff test identities. Select the organization at OAuth sign-in. After independently verifying the users and organization, an operator links existing staff IDs to the correct organization with member role in D1. Verify current roles, sign out and reconnect. Use different companies and accounts for isolation tests. Supply their two organization IDs as COMPANY_A and COMPANY_B in the ignored setup file and run npm run db:seed only on an empty nonproduction branch. Never reset a shared branch. Q6 and E01 require separate scenario fixtures from the E18 open order. Use fresh fixture data between incompatible cases.

## Current staging handoff

Use the staging Neon project learn-mcp-step-21-staging, branch step-21-staging, database inventory and restricted login inventory_staging. The staging D1 ID is 07bc5ed0-170f-4df6-972e-53106b20db41. Set STAGING_D1_ID in the deployment environment. No production IDs are needed.

The restricted login is connected through learn-mcp-step-21-staging-db. Query caching is disabled. STAGING_HD_ID is b5eb8eaa1bba4d4297dcfdf44ad29aab. The private setup file was removed. Do not recreate this configuration. Never provide a password in chat. Keep the two Worker secrets independent and private.

### Diagnose an existing staging account

Verify the organization ID against the current staging D1 membership and intended account. Supply it as EXPECTED_STAGING_ORG in the local process environment. Run `npm run diagnose:staging -- karachi` or `npm run diagnose:staging -- lahore` from the step directory. Open the printed loopback address on the same computer in a private browser window within ten minutes. Use the existing staging login and consent only to stockroom:read. Close the private window before switching accounts.

This creates an OAuth client registration and sign-in records. It never seeds inventory or links members. Each comparison assumes the original named fixtures. Investigate changed balances before repeating, and never reset shared data to match a test. For a failed sign-in rerun with a fresh link. Keep callback URLs, credentials and browser storage private.

### Repeat the staging smoke test

Run `node scripts/staging-smoke.mjs --staging` only for an intentional live test. It uses the signed-in Cloudflare CLI for a single staff membership between new test identities. Each run creates fresh synthetic accounts, a test OAuth client and sample records. It retains no passwords or bearer tokens on disk. It requires Chrome and writes only harness screenshots to verification/browser. Keep those separate from claude.png and chatgpt.png. Ordinary CI never invokes this command.

## Release checklist

- Use a supported Node 24 release from 24.22 onward. Run npm ci, npm run typecheck, npm run check:architecture, npm run check:security, npm run check:evals, npm test, npm run test:db, npm run test:widgets and npm run build. Widget smoke needs Chrome. Local PostgreSQL is in memory and the Workers suite uses loopback port 45432 (below the Windows dynamic range 49152+, which Hyper-V can reserve after a reboot). Leave the port free.
- In the fork configure protected GitHub environments step-21-staging and step-21-production with required reviewers and restricted deployment branches. Add environment-scoped CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN and the four non-secret binding variables. CI runs local checks on changes. Only a manual dispatch from the default branch can deploy.
- After explicit staging approval, dispatch staging or run npm run deploy:staging. Check POST /mcp returns 401 with discovery metadata, then verify OAuth, Inspector, roles, real Neon isolation, receipt retries and widgets. Run all 25 cases in each client. Record browser and oracle results and review discrepancies before fixing them.
- Capture the tested revision, Worker version and migration state. Require independent human review. Change the release decision in VERIFICATION.md to APPROVED only after all gates pass. Protect the approval with the GitHub environment reviewer. The file check alone is not an authorization control.
- After separate publication approval dispatch production or run npm run deploy. Verify the production URL, authenticated journeys, logs and earlier Workers. Update the first line of NOTES.md with the verified URL only. Do not use synthetic seed scripts in production.

## Rollback

Before promotion record the last healthy Worker version, compatible D1 and Neon schema versions and restore point. Rehearse rollback on staging. On regression stop promotion and writes, restore the last healthy Worker in Cloudflare, then repeat the access, balance, receipt and trace checks. For a first deployment without a healthy predecessor disable the affected route until repaired. Prefer a forward corrective migration. Never roll back committed receipts blindly. Review any data restoration in an isolated branch and obtain explicit approval for destructive recovery. Document residual impact and recovery evidence.

