/**
 * Step 12: the queue CONSUMER, called directly (no queue), so every case is
 * deterministic (README prompts 5 and 6).
 *
 *   C-1 good and bad rows: the good rows become orders, each bad row gets ONE reason
 *   C-2 the same message twice (at-least-once delivery): no extra orders, same counts
 *   C-3 a transient failure (D1 unreachable) -> "retry", nothing written
 *   C-4 a dead-lettered message: its unsettled rows fail, settled rows stay, the import finishes
 *   C-5 more than 10 failures: get_import_status lists 10 and counts the rest
 *   C-6 a malformed message is acked and writes nothing
 *   C-7 the connector can't DELETE, TRUNCATE or rewrite the import tables
 */
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { handleImportMessage } from "../src/import-consumer";
import { callTool } from "./mcp-client";
import { CONNECTOR_ROLE, withOwnerDb } from "./owner-db";
import { goodRow, insertImport, messageFor, progressOf } from "./import-helpers";
import { orderCount, setupTwoCompanies, type TwoCompanies } from "./tenancy/companies";

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("Consumer");
}, 120_000);

describe("the import consumer", () => {
  it("C-1 and C-2. good rows become orders, bad rows get one reason each, and a redelivery changes nothing", async () => {
    const k = c.karachi;
    const admin = k.admin.user.userId;
    const rows = [
      goodRow(k, 1, 2),
      { rowNo: 2, cells: ["nobody@nowhere.example", "2026-11-02", k.productName, "1"] },
      { rowNo: 3, cells: [k.customerEmail, "2026-11-02", "No Such Product", "1"] },
      { rowNo: 4, cells: [k.customerEmail, "2099-01-01", k.productName, "1"] },
      { rowNo: 5, cells: [k.customerEmail, "2026-11-02", k.productName, "0"] },
      { rowNo: 6, cells: [k.customerEmail, "2026-13-45", k.productName, "1"] },
      { rowNo: 7, cells: [k.customerEmail, "2026-11-02"] },
    ];
    const importId = await insertImport(k, admin, rows.length);
    const before = await orderCount(k);
    const body = messageFor(k.orgId, admin, importId, rows);

    expect(await handleImportMessage(body, env.AUTH_DB, false)).toBe("ack");
    const first = await progressOf(k, importId);
    expect(first.done).toBe(1);
    expect(first.failed).toBe(6);
    expect(first.reasons[2]).toMatch(/No customer with the email/);
    expect(first.reasons[3]).toMatch(/Unknown product/);
    expect(first.reasons[4]).toMatch(/in the future/);
    expect(first.reasons[5]).toMatch(/^quantity .* is not valid/);
    expect(first.reasons[6]).toMatch(/^order_date .* is not valid/);
    expect(first.reasons[7]).toMatch(/expected 4 cells/);
    expect(await orderCount(k)).toBe(before + 1);

    // C-2: the queue delivers the same message again.
    expect(await handleImportMessage(body, env.AUTH_DB, false)).toBe("ack");
    const again = await progressOf(k, importId);
    expect(again).toEqual(first);
    expect(await orderCount(k)).toBe(before + 1);

    // The tool agrees: every row is settled, so the import is finished.
    const status = await callTool(k.admin.conn.token, "get_import_status", { import_id: importId });
    expect(status.result?.structuredContent).toMatchObject({ status: "finished", rows_done: 1, rows_failed: 6, more_failures: 0 });
  }, 120_000);

  it("C-3. a transient failure (D1 unreachable) asks for a retry and writes nothing", async () => {
    const k = c.karachi;
    const importId = await insertImport(k, k.admin.user.userId, 1);
    const brokenD1 = {
      prepare() {
        throw new Error("D1 is unreachable (test)");
      },
    } as unknown as D1Database;
    const outcome = await handleImportMessage(messageFor(k.orgId, k.admin.user.userId, importId, [goodRow(k, 1)]), brokenD1, false);
    expect(outcome).toBe("retry");
    expect(await progressOf(k, importId)).toMatchObject({ status: "running", done: 0, failed: 0 });
  }, 60_000);

  it("C-4. a dead-lettered message fails its unsettled rows, keeps the settled one, and the import finishes", async () => {
    const l = c.lahore; // enterprise database
    const admin = l.admin.user.userId;
    const importId = await insertImport(l, admin, 3);
    expect(await handleImportMessage(messageFor(l.orgId, admin, importId, [goodRow(l, 1)]), env.AUTH_DB, false)).toBe("ack");

    const dead = messageFor(l.orgId, admin, importId, [goodRow(l, 1), goodRow(l, 2), goodRow(l, 3)]);
    expect(await handleImportMessage(dead, env.AUTH_DB, true)).toBe("ack");
    const p = await progressOf(l, importId);
    expect(p.done).toBe(1);
    expect(p.failed).toBe(2);
    expect(p.reasons[2]).toMatch(/gave up/);
    expect(p.reasons[3]).toMatch(/gave up/);

    const status = await callTool(l.admin.conn.token, "get_import_status", { import_id: importId });
    expect(status.result?.structuredContent).toMatchObject({ status: "finished", rows_done: 1, rows_failed: 2 });
  }, 120_000);

  it("C-5. twelve failures: get_import_status lists ten and counts two more", async () => {
    const k = c.karachi;
    const admin = k.admin.user.userId;
    const rows = Array.from({ length: 12 }, (_, i) => ({ rowNo: i + 1, cells: [k.customerEmail, "2026-11-02", k.productName, "0"] }));
    const importId = await insertImport(k, admin, rows.length);
    expect(await handleImportMessage(messageFor(k.orgId, admin, importId, rows), env.AUTH_DB, false)).toBe("ack");

    const status = await callTool(k.admin.conn.token, "get_import_status", { import_id: importId });
    const sc = status.result?.structuredContent as { status: string; rows_failed: number; failures: unknown[]; more_failures: number };
    expect(sc.status).toBe("finished");
    expect(sc.rows_failed).toBe(12);
    expect(sc.failures).toHaveLength(10);
    expect(sc.more_failures).toBe(2);
  }, 120_000);

  it("C-6. a malformed message is acked and writes nothing", async () => {
    const before = await orderCount(c.karachi);
    expect(await handleImportMessage({ v: 1, importId: "not-a-uuid", rows: [] }, env.AUTH_DB, false)).toBe("ack");
    expect(await handleImportMessage("hello", env.AUTH_DB, false)).toBe("ack");
    expect(await orderCount(c.karachi)).toBe(before);
  }, 60_000);

  it("C-7. the connector can read and add import rows, but never DELETE, TRUNCATE or rewrite errors", async () => {
    const { rows } = await withOwnerDb((db) =>
      db.query<{ tbl: string; can_delete: boolean; can_truncate: boolean; can_update: boolean }>(
        `SELECT t AS tbl,
                has_table_privilege($1, t, 'DELETE') AS can_delete,
                has_table_privilege($1, t, 'TRUNCATE') AS can_truncate,
                has_table_privilege($1, t, 'UPDATE') AS can_update
           FROM unnest($2::text[]) AS t`,
        [CONNECTOR_ROLE, ["public.imports", "public.import_row_errors"]],
      ),
    );
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.can_delete, row.tbl).toBe(false);
      expect(row.can_truncate, row.tbl).toBe(false);
    }
    expect(rows.find((r) => r.tbl === "public.imports")?.can_update).toBe(true); // to mark an import refused
    expect(rows.find((r) => r.tbl === "public.import_row_errors")?.can_update).toBe(false);
  });
});
