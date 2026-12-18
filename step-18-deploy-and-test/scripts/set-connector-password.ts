/**
 * Gives the connector role (stockroom_connector, migration 0005) a NEW random
 * password on ONE Neon branch, and writes the connector's connection string to
 * a git-ignored file. Nobody types, sees or pastes the password: the script
 * makes it, sets it and saves it, and never prints it.
 *
 * Run it with node directly, never through npm (npm 12 echoes the command line
 * of every script it runs; the rule since step 06):
 *
 *   node --env-file=.env.dev     scripts/set-connector-password.ts step-18-dev
 *   node --env-file=.env.step-18 scripts/set-connector-password.ts step-18
 *
 * - DATABASE_URL, the OWNER's DIRECT string, comes from the git-ignored env file
 *   named with --env-file. The owner may change the connector's password.
 * - The password is 32 random bytes from node:crypto, as base64url (43
 *   characters, URL-safe, so it needs no escaping inside a connection string).
 * - On success it writes the connector's string for EVERY tenant database in
 *   src/tenant-databases.ts (the owner's host and sslmode, that database's
 *   name, user stockroom_connector and the new password). A role belongs to the
 *   whole branch, so the one new password opens both databases:
 *     step-18-dev -> .env.local
 *       CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE             (neondb)
 *       CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE  (stockroom_enterprise)
 *       (npm run dev's local Hyperdrive strings)
 *     step-18     -> .env.connector-step-18
 *       CONNECTOR_DATABASE_URL             (neondb)
 *       CONNECTOR_DATABASE_URL_ENTERPRISE  (stockroom_enterprise)
 *       (used to build the git-ignored hyperdrive.json for `cf hyperdrive create`, Phase G)
 *   Only those lines are created or replaced; any other line in the file stays.
 *   Both files match ".env.*" in the repo's .gitignore.
 * - It prints only the target label, the database the server reports, the file
 *   it wrote, and success or a SQLSTATE code. Never a password or a string.
 *
 * A role belongs to the whole Neon branch, not to one database, so one run per
 * branch is enough. Running it again simply rotates the password and rewrites
 * the line. The test branch is refused: the tests set their own random
 * password on every run (test/global-setup.ts).
 */
import pg from "pg";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TENANT_DATABASES, type TenantBinding } from "../src/tenant-databases.ts";
import { databaseUrlFor } from "./migrations.ts";

/** Each branch a person connects to, where its connector strings are saved, and the line name per binding. */
const TARGETS = {
  // Step 18: each environment has its own branch in the Neon project
  // learn-mcp-step-18, so each gets its OWN connector password.
  "step-18-dev": {
    file: ".env.local",
    key: (binding: TenantBinding) => `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`,
  },
  "step-18-staging": {
    file: ".env.connector-step-18-staging",
    key: (binding: TenantBinding) => (binding === "HYPERDRIVE" ? "CONNECTOR_DATABASE_URL" : `CONNECTOR_DATABASE_URL_${binding.replace(/^HYPERDRIVE_/, "")}`),
  },
  "step-18": {
    file: ".env.connector-step-18",
    key: (binding: TenantBinding) => (binding === "HYPERDRIVE" ? "CONNECTOR_DATABASE_URL" : `CONNECTOR_DATABASE_URL_${binding.replace(/^HYPERDRIVE_/, "")}`),
  },
} as const;
type Target = keyof typeof TARGETS;

/** 32 random bytes = 256 bits; base64url keeps it URL-safe. */
const PASSWORD_BYTES = 32;

/** The connector's role name, fixed: no other role's password can be changed by mistake. */
const CONNECTOR_ROLE = "stockroom_connector";

function isTarget(value: string | undefined): value is Target {
  return value !== undefined && Object.hasOwn(TARGETS, value);
}

/** A refusal of our own: its message is safe to print (it never holds a secret). */
class Refusal extends Error {}

/** The owner's string with the connector's name and password in its place. Host, database and sslmode stay. */
function connectorUrl(ownerUrl: string, password: string): string {
  const url = new URL(ownerUrl);
  url.username = CONNECTOR_ROLE;
  url.password = password; // base64url, so nothing needs percent-encoding
  return url.toString();
}

/**
 * Creates `file` or replaces the one `key=` line in it, keeping every other
 * line (and the file's own line ending). The file's contents are never printed.
 */
async function upsertEnvLine(file: string, key: string, value: string): Promise<void> {
  const existing = existsSync(file) ? await readFile(file, "utf8") : "";
  const eol = existing.includes("\r\n") ? "\r\n" : "\n";
  const lines = existing.length === 0 ? [] : existing.replace(/\r?\n$/, "").split(/\r?\n/);
  const kept = lines.filter((line) => !line.startsWith(`${key}=`));
  kept.push(`${key}=${value}`);
  await writeFile(file, kept.join(eol) + eol, { encoding: "utf8", mode: 0o600 });
}

const target = process.argv[2];
if (!isTarget(target)) {
  console.error(
    `Usage: node --env-file=<owner env file> scripts/set-connector-password.ts <${Object.keys(TARGETS).join(" | ")}>`,
  );
  process.exit(1);
}

const ownerUrl = process.env.DATABASE_URL;
if (!ownerUrl) {
  console.error(`DATABASE_URL is not set for "${target}". Pass the owner's env file with --env-file.`);
  process.exit(1);
}

// The step folder (one level above scripts/), wherever node is started from.
const stepDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const { file, key } = TARGETS[target];
const outFile = join(stepDir, file);

const client = new pg.Client({ connectionString: ownerUrl });
// Only the message is logged, never the error object (it could carry connection details).
client.on("error", (error) => console.error("pg client error:", error.message));

let passwordChanged = false;
try {
  await client.connect();
  const { rows: dbRows } = await client.query<{ name: string }>("SELECT current_database() AS name");
  const database = dbRows[0]?.name ?? "?";
  console.log(`Target: ${target} (database ${database})`);
  // The tests wipe the test databases and own the connector password there.
  if (database === "stockroom_test" || database === "stockroom_test_enterprise") {
    throw new Refusal("this is a test database; the tests set their own connector password");
  }

  // The role must already exist (migration 0005 creates it with NOBYPASSRLS).
  const { rows: roleRows } = await client.query<{ bypass: boolean }>(
    "SELECT rolbypassrls AS bypass FROM pg_roles WHERE rolname = $1",
    [CONNECTOR_ROLE],
  );
  if (roleRows.length === 0) throw new Refusal(`${CONNECTOR_ROLE} does not exist: run the migrations on this branch first`);
  if (roleRows[0]!.bypass) throw new Refusal(`${CONNECTOR_ROLE} has BYPASSRLS: fix the role before giving it a password`);

  const password = randomBytes(PASSWORD_BYTES).toString("base64url");

  // ALTER ROLE can't take a $1 parameter, so the database itself quotes the
  // password with format(%L) (the same as test/global-setup.ts), and we run the
  // statement it returns. That statement goes to the database only: it is
  // never logged, and errors below print only their code.
  const { rows } = await client.query<{ sql: string }>(
    `SELECT format('ALTER ROLE ${CONNECTOR_ROLE} PASSWORD %L', $1::text) AS sql`,
    [password],
  );
  await client.query(rows[0]!.sql);
  passwordChanged = true;

  const keys: string[] = [];
  for (const [binding, { database: name }] of Object.entries(TENANT_DATABASES) as Array<[TenantBinding, { database: string }]>) {
    await upsertEnvLine(outFile, key(binding), databaseUrlFor(connectorUrl(ownerUrl, password), name));
    keys.push(`${key(binding)} (${name})`);
  }
  console.log(`Done: ${CONNECTOR_ROLE} has a new password on ${target}; saved in ${file}: ${keys.join(", ")}.`);
} catch (error) {
  if (error instanceof Refusal) {
    console.error(`Not changed: ${error.message}`);
  } else if (passwordChanged) {
    // The password changed but the file could not be written: the new password
    // is now lost (it was never shown). Running the script again makes a fresh one.
    console.error(`The password changed, but ${file} could not be written. Run the script again to set and save a new one.`);
  } else {
    // A driver message could echo part of a statement: print only the SQLSTATE code.
    const code = typeof (error as { code?: unknown })?.code === "string" ? (error as { code: string }).code : "unknown";
    console.error(`Not changed: database error SQLSTATE ${code}`);
  }
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
