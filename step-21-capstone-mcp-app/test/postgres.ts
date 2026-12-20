import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { readFileSync } from "node:fs";
export default async function setup() {
  const db = await PGlite.create();
  await db.exec(readFileSync("db/migrations/001_inventory.sql", "utf8"));
  await db.exec("SET ROLE inventory_runtime");
  const server = new PGLiteSocketServer({ db, port: 54721, host: "127.0.0.1" });
  await server.start();
  return async () => {
    await server.stop();
    await db.close();
  };
}
