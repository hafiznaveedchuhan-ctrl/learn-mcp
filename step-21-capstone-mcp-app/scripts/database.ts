// Owner-only setup. Supply a fresh isolated target through an ignored environment file.
import { Client } from "pg";
import { readFileSync } from "node:fs";
const mode = process.argv[2];
const url = process.env.INVENTORY_OWNER_URL;
const target = process.env.INVENTORY_BRANCH;
if (
  !url ||
  !target ||
  !["step-21-test", "step-21", "step-21-dev", "step-21-staging"].includes(
    target,
  ) ||
  new URL(url).hostname !== process.env.INVENTORY_EXPECTED_HOST ||
  new URL(url).protocol !== "postgresql:" ||
  !new URL(url).hostname.endsWith(".neon.tech") ||
  new URL(url).hostname.includes("-pooler") ||
  !["migrate", "seed"].includes(mode ?? "")
)
  throw Error(
    "Verify branch, direct Neon hostname, owner URL and action locally.",
  );
if (mode === "seed" && target === "step-21")
  throw Error("Never seed production via this script.");
const db = new Client({ connectionString: url });
try {
  await db.connect();
  if (mode === "migrate")
    await db.query(readFileSync("db/migrations/001_inventory.sql", "utf8"));
  else {
    const orgs = [process.env.COMPANY_A, process.env.COMPANY_B];
    if (!orgs[0] || !orgs[1] || orgs[0] === orgs[1])
      throw Error("Two separate test organizations required");
    await db.query("begin");
    await db.query("set local search_path=inventory,pg_catalog");
    for (const org of orgs) {
      await db.query(
        "select set_config('app.tenant_id',$1,true),set_config('app.actor','test-fixture',true)",
        [org],
      );
      await db.query(readFileSync("db/seed.sql", "utf8"));
      if (org === orgs[1]) {
        await db.query(
          "insert into purchase_orders(po,supplier,notes) values('PO-900','North Supply','Second company fixture')",
        );
        await db.query(
          "insert into purchase_order_lines(po,sku,units,price_paisa) values('PO-900','A101',12,12345)",
        );
        await db.query(
          "insert into stock_movements(sku,delta,kind,reason) values('A100',73,'opening','Second company count')",
        );
      }
    }
    await db.query("commit");
  }
  console.log("Completed inventory " + mode + " for " + target);
} catch {
  console.error(
    "Inventory setup failed. Verify the isolated branch, permissions and clean baseline.",
  );
  process.exitCode = 1;
} finally {
  await db.end();
}
