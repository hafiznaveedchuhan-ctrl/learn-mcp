/**
 * Step 10, Phase G: creates the Worker's two Hyperdrive configs (shared and
 * enterprise, query caching OFF) straight from the connector strings that
 * scripts/set-connector-password.ts saved in the git-ignored .env.connector-step-18.
 *
 *   node --env-file=.env.connector-step-18         scripts/create-hyperdrive.ts --env production [--dry-run] [--only <config-name>]
 *   node --env-file=.env.connector-step-18-staging scripts/create-hyperdrive.ts --env staging    [--dry-run] [--only <config-name>]
 *
 * Step 18: --env is required, so a config is never created under the wrong
 * environment's name. Staging and production each have their own branch and
 * connector password, and so their own pair of configs.
 *
 * --only creates just that one config (for example when the other already exists),
 * because this script never checks what already exists on the account.
 *
 * Why a script instead of a hand-edited hyperdrive.json:
 * - nobody copies a password by hand, so it never lands in a chat or a file Claude reads;
 * - the request body goes to cf as ONE process argument (no shell), so Windows
 *   PowerShell 5.1 can't strip its double quotes (it does with --body (Get-Content ...));
 * - it runs cf with node directly, never through npx/npm, which echo the command line.
 *
 * It prints only each config's name, database, id and caching setting. Never a
 * password, a connection string or cf's raw output.
 */
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TENANT_DATABASES, type TenantBinding } from "../src/tenant-databases.ts";

const dryRun = process.argv.includes("--dry-run");
const stepDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const cfBin = join(stepDir, "node_modules", "cf", "bin", "cf");

// --env staging|production picks the config names (and must match the --env-file you passed).
const envIdx = process.argv.indexOf("--env");
const target = envIdx >= 0 ? process.argv[envIdx + 1] : undefined;
if (target !== "staging" && target !== "production") {
  console.error('--env is required: "--env staging" (with --env-file=.env.connector-step-18-staging) or "--env production" (with --env-file=.env.connector-step-18).');
  process.exit(1);
}
const prefix = target === "staging" ? "learn-mcp-step-18-staging" : "learn-mcp-step-18";

/** Each binding, the env line set-connector-password.ts wrote for it, and the config name. */
const CONFIGS: Record<TenantBinding, { envKey: string; name: string }> = {
  HYPERDRIVE: { envKey: "CONNECTOR_DATABASE_URL", name: `${prefix}-shared` },
  HYPERDRIVE_ENTERPRISE: { envKey: "CONNECTOR_DATABASE_URL_ENTERPRISE", name: `${prefix}-enterprise` },
};

// --only <config-name>: create just that config. A misspelt name stops here, before any request.
const onlyIdx = process.argv.indexOf("--only");
const only = onlyIdx >= 0 ? process.argv[onlyIdx + 1] : undefined;
if (onlyIdx >= 0 && !Object.values(CONFIGS).some((c) => c.name === only)) {
  console.error(`--only: unknown config name "${only ?? ""}". Use one of: ${Object.values(CONFIGS).map((c) => c.name).join(", ")}.`);
  process.exit(1);
}

let failed = false;
for (const [binding, { envKey, name }] of Object.entries(CONFIGS) as Array<[TenantBinding, { envKey: string; name: string }]>) {
  if (only && name !== only) continue;
  const raw = process.env[envKey];
  if (!raw) {
    console.error(`${name}: ${envKey} is not set. Run with the matching --env-file (written by scripts/set-connector-password.ts).`);
    failed = true;
    continue;
  }
  const url = new URL(raw.trim());
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  const password = decodeURIComponent(url.password);
  // Checks whose messages never include a secret.
  const problems: string[] = [];
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") problems.push("not a postgres URL");
  if (decodeURIComponent(url.username) !== "stockroom_connector") problems.push("user is not stockroom_connector");
  if (url.hostname.includes("-pooler")) problems.push("host is the -pooler host; Hyperdrive needs the DIRECT host");
  if (database !== TENANT_DATABASES[binding].database) problems.push(`database is not ${TENANT_DATABASES[binding].database}`);
  if (!password) problems.push("no password");
  if (problems.length > 0) {
    console.error(`${name}: refused (${problems.join("; ")}).`);
    failed = true;
    continue;
  }

  const body = {
    name,
    origin: { scheme: "postgres", host: url.hostname, port: Number(url.port || 5432), database, user: "stockroom_connector", password },
    // Off: the cache keys on the query text, not on the company set inside the transaction (book lesson 19.9).
    caching: { disabled: true },
  };
  const args = [cfBin, "hyperdrive", "create", "--body", JSON.stringify(body), ...(dryRun ? ["--dry-run"] : [])];
  const run = spawnSync(process.execPath, args, { encoding: "utf8", cwd: stepDir });
  const scrub = (text: string) => text.split(password).join("<redacted>").split(raw).join("<redacted>");

  // cf prints JSON; a dry run shows the request, a real run the created config.
  let parsed: Record<string, unknown> | undefined;
  try {
    parsed = JSON.parse(run.stdout) as Record<string, unknown>;
  } catch {
    parsed = undefined;
  }
  if (run.status !== 0 || !parsed) {
    console.error(`${name}: cf failed (exit ${run.status}).`);
    console.error(scrub(`${run.stderr}\n${run.stdout}`).trim().split("\n").slice(0, 8).join("\n"));
    failed = true;
    continue;
  }
  const config = (parsed.result ?? parsed.body ?? parsed) as { id?: string; name?: string; caching?: { disabled?: boolean } };
  console.log(
    dryRun
      ? `${name} (${database}): dry run OK, caching disabled = ${config.caching?.disabled}`
      : `${name} (${database}): id ${config.id}, caching disabled = ${config.caching?.disabled}`,
  );
}
if (failed) process.exitCode = 1;
