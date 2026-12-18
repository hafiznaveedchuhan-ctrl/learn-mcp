/**
 * Step 13: report runs, tenant isolation and authority at publish time.
 *
 *   T-1 get_report_status and approve_report with the other company's run id:
 *       "not found", the same answer as an id that doesn't exist, and nothing changes
 *   T-2 an approval event whose payload names another company: refused, not published
 *   R-1 the approver is DEMOTED between approving and publishing: refused, not published
 *   R-2 the starter is REMOVED before approval: refused, not published, and an
 *       enterprise company's run row is in its own database only
 */
import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { APPROVAL_EVENT } from "../../src/reports";
import { callTool, type RpcResult, type ToolResult } from "../mcp-client";
import { callConfirmed, callConfirmedIfAsked } from "../confirm-helpers";
import { addMember, connect, signUpUser } from "../oauth";
import { withOwnerTenant } from "../owner-db";
import { expectedSummary, paramsFor, plantReport, reportRow, waitForStage } from "../report-helpers";
import { DIRECTIONS, pair, setupTwoCompanies, type TwoCompanies } from "./companies";

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("ReportAuth");
}, 120_000);

const textOf = (res: RpcResult<ToolResult>) => res.result?.content[0]?.text ?? res.error?.message ?? "";
const sc = (res: RpcResult<ToolResult>) => (res.result?.structuredContent ?? {}) as Record<string, unknown>;

describe.each(DIRECTIONS)("%s", (direction) => {
  it("T-1. the other company's run id answers 'not found' on status and approve, like an unknown id", async () => {
    const { a, b } = pair(c, direction);
    const theirs = await plantReport(b, b.admin.user.userId, "awaiting_approval", expectedSummary(b));
    const unknownId = crypto.randomUUID();
    const same = (r: RpcResult<ToolResult>, id: string) => textOf(r).replace(id, "<id>");

    for (const tool of ["get_report_status", "approve_report"]) {
      const other = await callTool(a.admin.conn.token, tool, { run_id: theirs });
      const unknown = await callTool(a.admin.conn.token, tool, { run_id: unknownId });
      expect(other.result?.isError, tool).toBe(true);
      expect(same(other, theirs), tool).toBe(same(unknown, unknownId));
      expect(same(other, theirs), tool).toMatch(/^No report run <id> in your company/);
    }
    // Nothing moved in B: no event was sent, the run still waits.
    expect(await reportRow(b, theirs)).toMatchObject({ stage: "awaiting_approval", approved_by: null });
  }, 60_000);
});

describe("authority at publish time", () => {
  it("T-2. an approval whose payload names another company is refused, not published", async () => {
    const k = c.karachi;
    const runId = crypto.randomUUID();
    const instance = await introspectWorkflowInstance(env.SALES_REPORT, runId);
    try {
      await instance.modify(async (m) => {
        await m.disableRetryDelays();
        // A real Karachi admin, but the payload says Lahore.
        await m.mockEvent({ type: APPROVAL_EVENT, payload: { approverUserId: k.admin.user.userId, orgId: c.lahore.orgId } });
      });
      await env.SALES_REPORT.create({ id: runId, params: paramsFor(k.orgId, k.admin.user.userId) });
      await instance.waitForStatus("complete");
      expect(await instance.getOutput()).toMatchObject({ stage: "refused", reason: "the approval was not for this company" });
    } finally {
      await instance.dispose();
    }
    expect(await reportRow(k, runId)).toMatchObject({
      stage: "refused",
      refused_reason: "the approval was not for this company",
      approved_by: null,
      published_at: null,
    });
  }, 120_000);

  it("R-1. the approver is demoted between approving and publishing: the report is refused, not published", async () => {
    const k = c.karachi;
    const approver = await signUpUser("Approver Demoted");
    await addMember(k.orgId, approver.userId, "admin");
    const approverConn = await connect(approver.cookie, k.orgId);

    const runId = crypto.randomUUID();
    const instance = await introspectWorkflowInstance(env.SALES_REPORT, runId);
    try {
      // "check authority" fails once and is retried after its normal 10-second
      // delay: a fixed window in which the demotion lands AFTER the approval.
      await instance.modify(async (m) => {
        await m.mockStepError({ name: "check authority" }, new Error("held for the test"), 1);
      });
      await env.SALES_REPORT.create({ id: runId, params: paramsFor(k.orgId, k.member.user.userId) });
      await waitForStage(k, runId, ["awaiting_approval"]);

      // The approval itself is valid: the tool accepts it from a current admin.
      const approved = await callConfirmedIfAsked(approverConn.token, "approve_report", { run_id: runId });
      expect(approved.result?.isError, textOf(approved)).not.toBe(true);
      expect(sc(approved).status).toBe("approval_sent");

      // Then, before the Workflow publishes, the approver loses admin.
      await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?").bind(k.orgId, approver.userId).run();

      await instance.waitForStatus("complete");
      expect(await instance.getOutput()).toMatchObject({ stage: "refused" });
    } finally {
      await instance.dispose();
    }
    const row = await reportRow(k, runId);
    expect(row).toMatchObject({ stage: "refused", approved_by: null, published_at: null });
    expect(row!.refused_reason).toMatch(/no longer an admin/);

    const status = sc(await callTool(k.admin.conn.token, "get_report_status", { run_id: runId }));
    expect(status).toMatchObject({ stage: "refused", report: null });
  }, 180_000);

  it("R-2. the starter is removed before approval: the report is refused, and the row stays in its own database", async () => {
    const l = c.lahore; // enterprise database
    const starter = await signUpUser("Starter Removed");
    await addMember(l.orgId, starter.userId, "member");

    const runId = crypto.randomUUID();
    const instance = await introspectWorkflowInstance(env.SALES_REPORT, runId);
    try {
      await instance.modify(async (m) => {
        await m.disableRetryDelays();
      });
      await env.SALES_REPORT.create({ id: runId, params: paramsFor(l.orgId, starter.userId) });
      await waitForStage(l, runId, ["awaiting_approval"]);

      const removed = await callConfirmed(l.admin.conn.token, "remove_member", { email: starter.email });
      expect(removed.result?.isError, JSON.stringify(removed.result)).not.toBe(true);

      const approved = await callConfirmedIfAsked(l.admin.conn.token, "approve_report", { run_id: runId });
      expect(sc(approved).status, textOf(approved)).toBe("approval_sent");

      await instance.waitForStatus("complete");
      expect(await instance.getOutput()).toMatchObject({ stage: "refused" });
    } finally {
      await instance.dispose();
    }
    const row = await reportRow(l, runId);
    expect(row).toMatchObject({ stage: "refused", approved_by: null, published_at: null });
    expect(row!.refused_reason).toMatch(/no longer a member/);

    // Acting for Lahore in the SHARED database (so row-level security would show its rows): none there.
    const inShared = await withOwnerTenant(
      l.orgId,
      async (db) => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM public.sales_reports WHERE org_id = $1", [l.orgId])).rows[0]!.n,
      "HYPERDRIVE",
    );
    expect(inShared).toBe(0);
  }, 120_000);
});
