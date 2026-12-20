import { readdirSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";
const sql = readFileSync("db/migrations/001_inventory.sql", "utf8");
for (const pattern of [
  "FORCE ROW LEVEL SECURITY",
  "ENABLE ROW LEVEL SECURITY",
  "WITH CHECK",
  "NOBYPASSRLS",
  "security_invoker=true",
])
  assert(sql.includes(pattern), pattern);
const tenant = readFileSync("src/tenant.ts", "utf8");
assert(tenant.includes("set_config('app.tenant_id',$1,true)"));
for (const folder of [
  "src",
  "widgets/src",
  "test",
  "scripts",
  "db",
  "evals",
  "verification",
  ".",
]) {
  for (const entry of readdirSync(folder, {
    recursive: folder !== ".",
    withFileTypes: true,
  })) {
    if (
      !entry.isFile() ||
      !/[.](ts|tsx|sql|md|json|txt|mjs|html)$/.test(entry.name)
    )
      continue;
    const file = entry.parentPath + "/" + entry.name;
    const content = readFileSync(file, "utf8");
    if (
      /-----BEGIN (?:RSA |EC )?PRIVATE KEY-----|(?:sk_live_|sk_test_|sk-ant-)[A-Za-z0-9_-]{16,}|postgres(?:ql)?:\/\/[^\s:'"]+:[^\s'"]+@|Bearer eyJ[\w.-]{30,}/.test(
        content,
      )
    )
      throw Error("Inspect possible credential in " + file);
    if (
      folder === "widgets/src" &&
      /dangerouslySetInnerHTML|\.innerHTML\s*=/.test(content)
    )
      throw Error("Unsafe rendering in " + file);
  }
}
console.log("Static SQL, widget and credential-pattern checks passed.");
