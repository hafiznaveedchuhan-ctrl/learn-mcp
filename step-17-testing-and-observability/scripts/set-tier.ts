/**
 * Prints the exact command that moves ONE company to a tier (an operator
 * action: no tool can change a tier). It runs nothing itself: you read the
 * command, then run it. A tier is a routing decision in D1's tenant table
 * (migrations/0003); the binding comes from src/tenant-databases.ts.
 *
 *   node scripts/set-tier.ts <organizationId> <shared|enterprise> [--remote]
 *
 * Without --remote it prints the command for your LOCAL D1 (npm run dev);
 * with --remote, for the deployed one.
 *
 * IMPORTANT: set the tier BEFORE the company has business data. Changing it
 * does not move rows between databases: a company moved later would stop
 * seeing the rows it already has in the other database.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TENANT_DATABASES, type TenantBinding } from "../src/tenant-databases.ts";

const [orgId, tier, flag] = process.argv.slice(2);

// Better Auth's ids are letters, digits, "_" and "-". Anything else is refused,
// so nothing can be smuggled into the SQL text below.
if (!orgId || !/^[A-Za-z0-9_-]{1,64}$/.test(orgId) || (tier !== "shared" && tier !== "enterprise") || (flag && flag !== "--remote")) {
  console.error("Usage: node scripts/set-tier.ts <organizationId> <shared|enterprise> [--remote]");
  process.exit(1);
}

const binding = (Object.keys(TENANT_DATABASES) as TenantBinding[]).find((b) => TENANT_DATABASES[b].tier === tier);
if (!binding) {
  console.error(`No database is listed for tier ${tier} in src/tenant-databases.ts.`);
  process.exit(1);
}

// Step 10, Phase B: cf d1 query takes the database ID (not its name) and runs
// against the REMOTE database unless --local is given. The ID is read from
// cloudflare.config.ts (an id is not a secret).
const configText = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "cloudflare.config.ts"), "utf8");
const d1Id = /AUTH_DB:\s*bindings\.d1\(\{[^}]*\bid:\s*"([^"]+)"/.exec(configText)?.[1] ?? "<AUTH_DB id from cloudflare.config.ts>";
const where = flag === "--remote" ? "" : " --local";
const sql = `UPDATE tenant SET tier = '${tier}', databaseBinding = '${binding}' WHERE organizationId = '${orgId}'; SELECT organizationId, tier, databaseBinding FROM tenant WHERE organizationId = '${orgId}';`;
console.log(`Moves company ${orgId} to tier ${tier} (binding ${binding}, database ${TENANT_DATABASES[binding].database}).`);
console.log("Run this from step-17-testing-and-observability (it changes no data rows, only the routing):\n");
console.log(`npx cf d1 query ${d1Id}${where} --sql "${sql}"`);
