/**
 * Step 12: the bulk_import_orders tool over MCP, with real tokens and the real
 * queue (cloudflare.config.ts's triggers, read through `config: true`).
 *
 *   I-1 a good CSV answers at once with an import_id, the batch count and
 *       status running; the queue consumer then finishes it in the background
 *   I-2 a wrong header (an extra org_id or company column), more than 1000 rows,
 *       more than 100 KB, or a member caller: refused, and no import is recorded
 *   I-3 the per-user write limit applies to bulk_import_orders too
 *   I-4 the two tools' annotations
 */
import { beforeAll, describe, expect, it } from "vitest";
import { IMPORT_HEADER, MAX_IMPORT_BYTES, MAX_IMPORT_ROWS } from "../src/imports";
import { WRITE_LIMIT } from "../src/user-state";
import { callTool, mcpRequest, type RpcResult, type ToolResult } from "./mcp-client";
import { PAST_DATE, importCount } from "./import-helpers";
import { connectNewUser } from "./oauth";
import { setupTwoCompanies, type TwoCompanies } from "./tenancy/companies";

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("Importer");
}, 120_000);

const textOf = (res: RpcResult<ToolResult>) => res.result?.content[0]?.text ?? res.error?.message ?? "";
const refused = (res: RpcResult<ToolResult>) => res.error !== undefined || res.result?.isError === true;
const sc = (res: RpcResult<ToolResult>) => res.result?.structuredContent as Record<string, unknown>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("bulk_import_orders", () => {
  it("I-1. a 51-row CSV starts at once in 2 batches, and the queue finishes it in the background", async () => {
    const k = c.karachi;
    const good = [1, 2, 3].map((q) => `${k.customerEmail},${PAST_DATE},${k.productName},${q}`);
    const bad = Array.from({ length: 48 }, () => `${k.customerEmail},${PAST_DATE},${k.productName},0`);
    const csv = [IMPORT_HEADER, ...good, ...bad].join("\n");

    const res = await callTool(k.admin.conn.token, "bulk_import_orders", { csv });
    expect(refused(res), textOf(res)).toBe(false);
    const started = sc(res) as { import_id: string; total_rows: number; batches: number; status: string };
    expect(started).toMatchObject({ total_rows: 51, batches: 2, status: "running" });
    expect(started.import_id).toMatch(/^[0-9a-f-]{36}$/);

    // The consumer runs in the background: poll the status tool, like the model would.
    let status: Record<string, unknown> = {};
    for (let i = 0; i < 60; i++) {
      status = sc(await callTool(k.admin.conn.token, "get_import_status", { import_id: started.import_id }));
      if (status.status !== "running") break;
      await sleep(2_000);
    }
    expect(status).toMatchObject({ status: "finished", total_rows: 51, rows_done: 3, rows_failed: 48, more_failures: 38 });
    expect((status.failures as unknown[]).length).toBe(10);
  }, 180_000);

  it("I-2. a wrong header, too many rows, too many bytes or a member caller: refused, nothing recorded", async () => {
    const l = c.lahore;
    const before = await importCount(l);
    const row = `${l.customerEmail},${PAST_DATE},${l.productName},1`;
    const cases: Array<[string, string, string]> = [
      ["extra org_id column", `${IMPORT_HEADER},org_id\n${row},${c.karachi.orgId}`, l.admin.conn.token],
      ["company column", `company,${IMPORT_HEADER}\nKarachi,${row}`, l.admin.conn.token],
      ["too many rows", [IMPORT_HEADER, ...Array.from({ length: MAX_IMPORT_ROWS + 1 }, () => row)].join("\n"), l.admin.conn.token],
      ["too many bytes", `${IMPORT_HEADER}\n${row},${"x".repeat(MAX_IMPORT_BYTES)}`, l.admin.conn.token],
      ["member caller", `${IMPORT_HEADER}\n${row}`, l.member.conn.token],
    ];
    for (const [name, csv, token] of cases) {
      const res = await callTool(token, "bulk_import_orders", { csv });
      expect(refused(res), name).toBe(true);
    }
    // Step 16: a member's token has no stockroom:admin: HTTP 403 before the tool runs.
    const member = await callTool(l.member.conn.token, "bulk_import_orders", { csv: `${IMPORT_HEADER}\n${row}` });
    expect(member.status).toBe(403);
    expect(member.result).toBeUndefined();
    const header = await callTool(l.admin.conn.token, "bulk_import_orders", { csv: `${IMPORT_HEADER},org_id\n${row},x` });
    expect(textOf(header)).toMatch(/first line must be exactly this header/);
    expect(await importCount(l)).toBe(before);
  }, 120_000);

  it("I-3. the 21st write call in a minute is refused by the rate limit, before anything else", async () => {
    // Step 16: a member's call now stops at the scope check (HTTP 403) and never
    // reaches the limit, so a NEW admin (nobody else writes as them) spends the
    // minute's writes on clear_draft first calls, which count and change nothing.
    const admin = (await connectNewUser("Import Limit Admin")).token;
    const csv = `${IMPORT_HEADER}\n${c.karachi.customerEmail},${PAST_DATE},${c.karachi.productName},1`;
    // All at once, so they land inside one window even when each call is slow.
    const writes = await Promise.all(Array.from({ length: WRITE_LIMIT }, () => callTool(admin, "clear_draft", {})));
    for (const res of writes) expect(textOf(res)).toMatch(/Confirmation needed/);
    const over = await callTool(admin, "bulk_import_orders", { csv });
    expect(textOf(over)).toMatch(/Rate limit reached/);
    expect(textOf(over)).toMatch(/bulk_import_orders changed nothing/);
  }, 120_000);

  it("I-4. annotations: bulk_import_orders writes (not destructive, not idempotent); get_import_status only reads", async () => {
    const res = await mcpRequest<{ tools: Array<{ name: string; annotations?: Record<string, boolean> }> }>(c.karachi.admin.conn.token, "tools/list", {});
    const byName = new Map((res.result?.tools ?? []).map((t) => [t.name, t.annotations ?? {}]));
    expect(byName.get("bulk_import_orders")).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
    expect(byName.get("get_import_status")?.readOnlyHint).toBe(true);
  });
});
