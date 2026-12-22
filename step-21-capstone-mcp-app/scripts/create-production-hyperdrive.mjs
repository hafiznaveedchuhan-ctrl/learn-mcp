// Creates the production Hyperdrive binding from a git-ignored hyperdrive.json
// that the learner writes by hand (it holds the database password). It checks
// the target before creating anything and never prints the file or the
// password. Mirrors scripts/create-staging-hyperdrive.mjs.
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const config = JSON.parse(
  readFileSync("hyperdrive.json", "utf8").replace(/^\uFEFF/, ""),
);
const o = config.origin ?? {};
const ok =
  config.name === "learn-mcp-step-21-db" &&
  o.host === "ep-lively-bird-bfduhr6s.c-5.us-west-2.aws.neon.tech" &&
  o.user === "inventory_prod" &&
  o.database === "inventory" &&
  o.scheme === "postgres" &&
  Number(o.port) === 5432 &&
  config.caching?.disabled === true &&
  typeof o.password === "string" &&
  o.password.length >= 16;
if (!ok) {
  console.error(
    "hyperdrive.json does not match the production target (name, host, user inventory_prod, database inventory, port 5432, caching disabled, password present). Nothing was created.",
  );
  process.exit(1);
}
const child = spawnSync(
  process.execPath,
  ["node_modules/cf/bin/cf", "hyperdrive", "create", "--body", JSON.stringify(config)],
  { encoding: "utf8", windowsHide: true },
);
if (child.status !== 0) {
  console.error(
    "Cloudflare could not create the production binding. No credential output shown. Check the Neon login and tell the agent.",
  );
  process.exit(1);
}
const id = /"id":\s*"([0-9a-f]{32})"/.exec(child.stdout ?? "")?.[1];
console.log(
  "Production Hyperdrive created" +
    (id ? " with id " + id : "") +
    ". Delete hyperdrive.json now and tell the agent it is ready.",
);
