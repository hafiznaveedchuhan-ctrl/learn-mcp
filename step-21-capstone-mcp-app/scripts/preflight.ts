import { readFileSync } from "node:fs";
const target = process.argv[2];
if (!["production", "staging"].includes(target ?? ""))
  throw Error("Select staging or production");
const prefix = target === "production" ? "PROD_" : "STAGING_";
const id = process.env[prefix + "D1_ID"] ?? "";
const hd = process.env[prefix + "HD_ID"] ?? "";
if (
  !/^[0-9a-f-]{36}$/i.test(id) ||
  !/^[0-9a-f]{32}$/i.test(hd) ||
  !/[1-9a-f]/i.test(id) ||
  !/[1-9a-f]/i.test(hd) ||
  process.env.PROD_D1_ID === process.env.STAGING_D1_ID ||
  process.env.PROD_HD_ID === process.env.STAGING_HD_ID
)
  throw Error(
    "Missing or overlapping environment bindings. Check Step 21 D1 and Hyperdrive IDs.",
  );
if (
  target === "production" &&
  !readFileSync("VERIFICATION.md", "utf8").includes(
    "Release decision: APPROVED",
  )
)
  throw Error("Complete and approve staging verification before release.");
