import { readdirSync, readFileSync } from "node:fs";
for (const file of readdirSync("src", {
  recursive: true,
  encoding: "utf8",
}).filter((p) => p.endsWith(".ts"))) {
  const source = readFileSync("src/" + file, "utf8");
  if (
    file !== "tenant.ts" &&
    /['"]pg['"]|set_config\(|HYPERDRIVE|['"]BEGIN['"]/.test(source)
  )
    throw Error("Database boundary: " + file);
  if (
    /step-\d\d-.*\/src|window\.openai|@modelcontextprotocol\/sdk|McpAgent/.test(
      source,
    )
  )
    throw Error("Portability: " + file);
  if (file !== "draft.ts" && /idFromName\(/.test(source))
    throw Error("Draft boundary: " + file);
}
console.log("Architecture checks passed");
