/**
 * Step 05, Phase A: the Neon connection (src/db.ts) and the migration runner
 * (scripts/migrations.ts), tested against the REAL test database
 * (stockroom_test on the step-08-test branch), never a mock.
 *
 * The runner tests use their own scratch schema, runner_test, and record into
 * runner_test.schema_migrations, so they never touch the real
 * public.schema_migrations that test/global-setup.ts filled.
 */
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { withDb } from "../src/db";
import {
  MIGRATIONS_TABLE,
  TEST_DATABASE_NAME,
  assertTestDatabase,
  checksum,
  resetTestDatabase,
  runMigrations,
  type Migration,
  type Queryable,
} from "../scripts/migrations.ts";

describe("Neon connection (src/db.ts)", () => {
  it("connects to the test database, never a live branch (step-09, step-08 or step-08-dev)", async () => {
    const name = await withDb(async (client) => {
      const { rows } = await client.query<{ name: string }>("SELECT current_database() AS name");
      return rows[0]?.name;
    });
    expect(name).toBe(TEST_DATABASE_NAME);
  });

  it("attaches an error listener to every Client it opens", async () => {
    const listeners = await withDb(async (client) => client.listenerCount("error"));
    expect(listeners).toBeGreaterThanOrEqual(1);
  });

  it("closes the connection even when a query fails", async () => {
    let opened: Client | undefined;
    await expect(
      withDb(async (client) => {
        opened = client;
        await client.query("SELECT * FROM no_such_table_anywhere");
      }),
    ).rejects.toThrow(/no_such_table_anywhere/);
    // The finally block ended it: the same client can no longer be used.
    await expect(opened!.query("SELECT 1")).rejects.toThrow();
  });

  it("global setup recorded its migrations in public.schema_migrations", async () => {
    const exists = await withDb(async (client) => {
      const { rows } = await client.query<{ table: string | null }>("SELECT to_regclass($1)::text AS table", [MIGRATIONS_TABLE]);
      return rows[0]?.table;
    });
    expect(exists).toBe("schema_migrations");
  });
});

describe("migration runner (scripts/migrations.ts)", () => {
  const TABLE = "runner_test.schema_migrations";
  let client: Client;

  // Two tiny migrations that teach the vocabulary: 0001 makes a table whose
  // PRIMARY KEY (id) identifies each row; 0002 makes a table whose FOREIGN KEY
  // (category_id) must point at an existing row of 0001's table. 0002 can only
  // succeed if 0001 ran first, so this also proves the order.
  const m1: Migration = {
    filename: "0001_categories.sql",
    sql: "CREATE TABLE runner_test.categories (id int PRIMARY KEY, name text NOT NULL UNIQUE);",
  };
  const m2: Migration = {
    filename: "0002_products.sql",
    sql:
      "CREATE TABLE runner_test.products (id int PRIMARY KEY, category_id int NOT NULL REFERENCES runner_test.categories (id));",
  };

  beforeEach(async () => {
    if (client) await client.end().catch(() => {});
    // Step 06: the runner is the OWNER's tool (it creates schemas); the Worker's
    // connector role may not, so these tests connect as the owner.
    client = new Client({ connectionString: env.TEST_OWNER_DATABASE_URL });
    client.on("error", (error) => console.error("pg client error (runner test):", error.message));
    await client.connect();
    await client.query("DROP SCHEMA IF EXISTS runner_test CASCADE; CREATE SCHEMA runner_test;");
  });

  afterAll(async () => {
    await client.query("DROP SCHEMA IF EXISTS runner_test CASCADE").catch(() => {});
    await client.end().catch(() => {});
  });

  it("applies files in file-name order and records each one with its checksum", async () => {
    // Passed out of order on purpose: the runner sorts by file name.
    const result = await runMigrations(client, [m2, m1], { table: TABLE });
    expect(result).toEqual({ applied: ["0001_categories.sql", "0002_products.sql"], skipped: [] });

    const { rows } = await client.query<{ filename: string; checksum: string }>(
      `SELECT filename, checksum FROM ${TABLE} ORDER BY filename`,
    );
    expect(rows).toEqual([
      { filename: m1.filename, checksum: checksum(m1.sql) },
      { filename: m2.filename, checksum: checksum(m2.sql) },
    ]);
    // The foreign key is real: a product pointing at a missing category is refused.
    await expect(client.query("INSERT INTO runner_test.products VALUES (1, 99)")).rejects.toThrow(/foreign key/);
  });

  it("a second run applies nothing", async () => {
    await runMigrations(client, [m1, m2], { table: TABLE });
    const again = await runMigrations(client, [m1, m2], { table: TABLE });
    expect(again).toEqual({ applied: [], skipped: ["0001_categories.sql", "0002_products.sql"] });
  });

  it("refuses a migration that was edited after it was applied", async () => {
    await runMigrations(client, [m1], { table: TABLE });
    const edited = { ...m1, sql: m1.sql.replace("name text", "title text") };
    await expect(runMigrations(client, [edited], { table: TABLE })).rejects.toThrow(/changed after it was applied/);
  });

  // Step 06: a Windows checkout may turn LF into CRLF. That is not an edit,
  // so it must not trip the "changed after it was applied" guard.
  it("checksum ignores Windows line endings (CRLF hashes the same as LF)", () => {
    expect(checksum("SELECT 1;\r\nSELECT 2;\r\n")).toBe(checksum("SELECT 1;\nSELECT 2;\n"));
    // A real change still changes the checksum.
    expect(checksum("SELECT 1;\nSELECT 2;\n")).not.toBe(checksum("SELECT 1;\nSELECT 3;\n"));
  });

  it("a migration recorded with LF and rerun with CRLF is skipped, not refused", async () => {
    const lf: Migration = { filename: "0001_lines.sql", sql: "CREATE TABLE runner_test.lines (id int);\nSELECT 1;\n" };
    await runMigrations(client, [lf], { table: TABLE });
    const crlf = { ...lf, sql: lf.sql.replace(/\n/g, "\r\n") };
    expect(crlf.sql).not.toBe(lf.sql); // really different bytes
    const again = await runMigrations(client, [crlf], { table: TABLE });
    expect(again).toEqual({ applied: [], skipped: ["0001_lines.sql"] });
  });

  it("rolls back a failing file completely and records nothing for it", async () => {
    const broken: Migration = {
      filename: "0002_broken.sql",
      sql: "CREATE TABLE runner_test.half_done (id int); SELECT * FROM runner_test.missing_table;",
    };
    await expect(runMigrations(client, [m1, broken], { table: TABLE })).rejects.toThrow(/0002_broken.sql failed/);

    const { rows } = await client.query<{ filename: string }>(`SELECT filename FROM ${TABLE}`);
    expect(rows.map((r) => r.filename)).toEqual(["0001_categories.sql"]);
    // The first statement of the broken file was rolled back too.
    const { rows: half } = await client.query("SELECT to_regclass('runner_test.half_done') AS t");
    expect(half[0]?.t).toBeNull();
  });
});

describe("test database guard", () => {
  it("refuses any database name except stockroom_test", () => {
    expect(() => assertTestDatabase("neondb")).toThrow(/Refusing to reset database "neondb"/);
    expect(() => assertTestDatabase("")).toThrow(/Refusing/);
    expect(() => assertTestDatabase(TEST_DATABASE_NAME)).not.toThrow();
  });

  it("resetTestDatabase pointed at neondb refuses BEFORE running any DROP", async () => {
    // A stand-in that reports it is neondb (like step-09, step-08 and step-08-dev) and
    // records every SQL text it is sent. Only the name check may run.
    const sent: string[] = [];
    const pretendNeondb: Queryable = {
      async query<R>(text: string) {
        sent.push(text);
        return { rows: [{ name: "neondb" }] as unknown as R[] };
      },
    };
    await expect(resetTestDatabase(pretendNeondb)).rejects.toThrow(/Refusing to reset database "neondb"/);
    expect(sent).toEqual(["SELECT current_database() AS name"]);
    expect(sent.join(" ")).not.toMatch(/DROP/i);
  });
});
