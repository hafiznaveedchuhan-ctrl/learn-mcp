/**
 * Step 12: queue messages, tenant isolation and authority at run time.
 *
 *   T-1 a message whose envelope says company B, carrying A's import id:
 *       nothing is written in either company
 *   T-2 get_import_status with the other company's import id: "not found",
 *       the same answer as an id that doesn't exist
 *   T-3 an enterprise company's imported orders land only in its own database
 *   R-1 the importer is REMOVED after batch 1: later batches write nothing and
 *       the import is refused with a reason
 *   R-2 the importer is DEMOTED to member after batch 1: the same
 */
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { handleImportMessage } from "../../src/import-consumer";
import { goodRow, insertImport, messageFor, progressOf } from "../import-helpers";
import { callTool } from "../mcp-client";
import { callConfirmed } from "../confirm-helpers";
import { addMember, signUpUser } from "../oauth";
import { withOwnerDb } from "../owner-db";
import { DIRECTIONS, orderCount, pair, setupTwoCompanies, type TwoCompanies } from "./companies";

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("ImportAuth");
}, 120_000);

describe.each(DIRECTIONS)("%s", (direction) => {
  it("T-1. an envelope for company B with A's import id writes nothing anywhere", async () => {
    const { a, b } = pair(c, direction);
    const importId = await insertImport(a, a.admin.user.userId, 1);
    const [beforeA, beforeB] = [await orderCount(a), await orderCount(b)];
    // B's own admin, B's company, but A's import: B can't see it, so nothing happens.
    const body = messageFor(b.orgId, b.admin.user.userId, importId, [goodRow(b, 1)]);
    expect(await handleImportMessage(body, env.AUTH_DB, false)).toBe("ack");
    expect(await orderCount(a)).toBe(beforeA);
    expect(await orderCount(b)).toBe(beforeB);
    expect(await progressOf(a, importId)).toMatchObject({ status: "running", done: 0, failed: 0 });
  }, 120_000);

  it("T-2. get_import_status with the other company's id answers 'not found', like an unknown id", async () => {
    const { a, b } = pair(c, direction);
    const theirs = await insertImport(b, b.admin.user.userId, 1);
    const other = await callTool(a.admin.conn.token, "get_import_status", { import_id: theirs });
    const unknownId = crypto.randomUUID();
    const unknown = await callTool(a.admin.conn.token, "get_import_status", { import_id: unknownId });
    expect(other.result?.isError).toBe(true);
    expect(unknown.result?.isError).toBe(true);
    // Same words for both: only the id they asked about differs.
    const textOf = (r: typeof other, id: string) => (r.result?.content[0]?.text ?? "").replace(id, "<id>");
    expect(textOf(other, theirs)).toBe(textOf(unknown, unknownId));
    expect(textOf(other, theirs)).toMatch(/^No import <id> in your company/);
  }, 60_000);
});

describe("databases and authority at run time", () => {
  it("T-3. an enterprise company's imported order is in its own database only", async () => {
    const l = c.lahore;
    const importId = await insertImport(l, l.admin.user.userId, 1);
    expect(await handleImportMessage(messageFor(l.orgId, l.admin.user.userId, importId, [goodRow(l, 1)]), env.AUTH_DB, false)).toBe("ack");
    expect((await progressOf(l, importId)).done).toBe(1);
    const inShared = await withOwnerDb(
      async (db) =>
        (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM public.orders WHERE source_import_id = $1::uuid", [importId])).rows[0]!.n,
      "HYPERDRIVE",
    );
    expect(inShared).toBe(0);
  }, 60_000);

  it("R-1. the importer is removed after batch 1: batch 2 writes nothing and the import is refused", async () => {
    const k = c.karachi;
    const importer = await signUpUser("Importer Removed");
    await addMember(k.orgId, importer.userId, "admin");
    const importId = await insertImport(k, importer.userId, 2);

    expect(await handleImportMessage(messageFor(k.orgId, importer.userId, importId, [goodRow(k, 1)]), env.AUTH_DB, false)).toBe("ack");
    expect((await progressOf(k, importId)).done).toBe(1);

    const removed = await callConfirmed(k.admin.conn.token, "remove_member", { email: importer.email });
    expect(removed.result?.isError, JSON.stringify(removed.result)).not.toBe(true);

    expect(await handleImportMessage(messageFor(k.orgId, importer.userId, importId, [goodRow(k, 2)]), env.AUTH_DB, false)).toBe("ack");
    const p = await progressOf(k, importId);
    expect(p.done).toBe(1); // row 2 was never written
    expect(p.status).toBe("refused");
    expect(p.refused_reason).toMatch(/no longer a member/);

    const status = await callTool(k.admin.conn.token, "get_import_status", { import_id: importId });
    expect(status.result?.structuredContent).toMatchObject({ status: "refused", rows_done: 1 });
  }, 120_000);

  it("R-2. the importer is demoted to member after batch 1: batch 2 writes nothing and the import is refused", async () => {
    const l = c.lahore;
    const importer = await signUpUser("Importer Demoted");
    await addMember(l.orgId, importer.userId, "admin");
    const importId = await insertImport(l, importer.userId, 2);

    expect(await handleImportMessage(messageFor(l.orgId, importer.userId, importId, [goodRow(l, 1)]), env.AUTH_DB, false)).toBe("ack");
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?").bind(l.orgId, importer.userId).run();

    expect(await handleImportMessage(messageFor(l.orgId, importer.userId, importId, [goodRow(l, 2)]), env.AUTH_DB, false)).toBe("ack");
    const p = await progressOf(l, importId);
    expect(p.done).toBe(1);
    expect(p.status).toBe("refused");
    expect(p.refused_reason).toMatch(/no longer an admin/);
  }, 120_000);
});
