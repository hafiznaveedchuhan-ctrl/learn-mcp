/**
 * Step 13: the three report tools' own rules, over MCP with real tokens.
 *
 *   RT-1 a member can't approve: 403 Forbidden, and no event is sent
 *   RT-2 a run still being read (or already published) can't be approved
 *   RT-3 a future year is refused, and no run is recorded
 *   RT-4 the per-user write limit covers start_sales_report too
 *   RT-5 the annotations of the three tools
 */
import { beforeAll, describe, expect, it } from "vitest";
import { WRITE_LIMIT } from "../src/user-state";
import { callTool, mcpRequest, type RpcResult, type ToolResult } from "./mcp-client";
import { expectedSummary, plantReport, reportCount, reportRow } from "./report-helpers";
import { setupTwoCompanies, type TwoCompanies } from "./tenancy/companies";

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("ReportTools");
}, 120_000);

const textOf = (res: RpcResult<ToolResult>) => res.result?.content[0]?.text ?? res.error?.message ?? "";
const refused = (res: RpcResult<ToolResult>) => res.error !== undefined || res.result?.isError === true;
const sc = (res: RpcResult<ToolResult>) => (res.result?.structuredContent ?? {}) as Record<string, unknown>;

describe("the report tools", () => {
  it("RT-1. a member calling approve_report gets 403 Forbidden and the run is unchanged", async () => {
    const k = c.karachi;
    const runId = await plantReport(k, k.member.user.userId, "awaiting_approval", expectedSummary(k));
    const res = await callTool(k.member.conn.token, "approve_report", { run_id: runId });
    // Step 16: HTTP 403 insufficient_scope (no stockroom:admin), before the tool runs.
    expect(res.status).toBe(403);
    expect(res.result).toBeUndefined();
    expect((await reportRow(k, runId))?.stage).toBe("awaiting_approval");
  }, 60_000);

  it("RT-2. a run still reading, or already published, can't be approved", async () => {
    const l = c.lahore;
    const reading = await plantReport(l, l.member.user.userId, "reading");
    const res = await callTool(l.admin.conn.token, "approve_report", { run_id: reading });
    expect(refused(res)).toBe(true);
    expect(textOf(res)).toMatch(/is reading, so it can't be approved now: it is still being built/);

    // get_report_status still shows it, with no report yet (no Workflow is behind a planted row).
    const status = sc(await callTool(l.admin.conn.token, "get_report_status", { run_id: reading }));
    expect(status).toMatchObject({ stage: "reading", report: null, workflow_status: "unknown" });

    const published = await plantReport(l, l.member.user.userId, "published", expectedSummary(l));
    const again = await callTool(l.admin.conn.token, "approve_report", { run_id: published });
    expect(textOf(again)).toMatch(/is published, so it can't be approved now\./);
  }, 60_000);

  it("RT-3. a future year is refused and nothing is recorded", async () => {
    const k = c.karachi;
    const before = await reportCount(k);
    const res = await callTool(k.admin.conn.token, "start_sales_report", { year: 2099 });
    expect(refused(res)).toBe(true);
    expect(textOf(res)).toMatch(/2099 is in the future/);
    // Out of the schema's range: refused before the tool runs.
    expect(refused(await callTool(k.admin.conn.token, "start_sales_report", { year: 1999 }))).toBe(true);
    expect(await reportCount(k)).toBe(before);
  }, 60_000);

  it("RT-4. after the per-user write limit, start_sales_report is refused before it starts anything", async () => {
    const lee = c.lahore.member.conn.token; // nobody else in this file writes as Lee
    const before = await reportCount(c.lahore);
    // Step 16: a member's approve_report now stops at the scope check (HTTP 403)
    // and never reaches the limit, so the writes are clear_draft first calls:
    // each counts as a write call, then only asks for confirmation (nothing changes).
    // All at once, so they land inside one window even when each call is slow.
    const writes = await Promise.all(Array.from({ length: WRITE_LIMIT }, () => callTool(lee, "clear_draft", {})));
    for (const res of writes) expect(textOf(res)).toMatch(/Confirmation needed/);
    const over = await callTool(lee, "start_sales_report", { year: 2026 });
    expect(textOf(over)).toMatch(/Rate limit reached/);
    expect(textOf(over)).toMatch(/start_sales_report changed nothing/);
    expect(await reportCount(c.lahore)).toBe(before);
  }, 120_000);

  it("RT-5. annotations: start writes (not idempotent), status only reads, approve is idempotent and admin-only", async () => {
    const res = await mcpRequest<{ tools: Array<{ name: string; title?: string; description?: string; annotations?: Record<string, boolean> }> }>(
      c.karachi.admin.conn.token,
      "tools/list",
      {},
    );
    const byName = new Map((res.result?.tools ?? []).map((t) => [t.name, t]));
    expect(byName.get("start_sales_report")?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });
    expect(byName.get("get_report_status")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("approve_report")?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true });
    expect(byName.get("approve_report")?.title).toMatch(/\(admins only\)/);
    expect(byName.get("approve_report")?.description).toMatch(/USER to confirm/);
  });
});
