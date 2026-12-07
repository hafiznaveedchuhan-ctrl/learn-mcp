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

const where = flag === "--remote" ? "--remote" : "--local";
const sql = `UPDATE tenant SET tier = '${tier}', databaseBinding = '${binding}' WHERE organizationId = '${orgId}'; SELECT organizationId, tier, databaseBinding FROM tenant WHERE organizationId = '${orgId}';`;
console.log(`Moves company ${orgId} to tier ${tier} (binding ${binding}, database ${TENANT_DATABASES[binding].database}).`);
console.log("Run this from step-08-semantic-search-pgvector (it changes no data rows, only the routing):\n");
console.log(`node .\\node_modules\\wrangler\\bin\\wrangler.js d1 execute learn-mcp-step-08-auth ${where} --command "${sql}"`);
