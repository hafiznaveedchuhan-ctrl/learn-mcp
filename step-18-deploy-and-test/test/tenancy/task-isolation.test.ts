/**
 * Step 14: tasks across companies, inside a company, and when a user loses
 * their membership while a task waits (the submission checklist's two items).
 *
 *   T-1 (both directions) another company's task id gets the SAME "Task not
 *       found" (-32602) as an unknown id on tasks/get, tasks/update AND
 *       tasks/cancel, and the other company's run keeps waiting, untouched
 *   T-2 inside a company: a teammate who didn't start the task can't read,
 *       answer or cancel it; an admin can read and cancel it but not answer it
 *   R-1 the starter is REMOVED while the task waits in input_required; the
 *       confirmation arrives anyway: the task is CANCELLED with a clear reason,
 *       and no order is read and nothing is saved or published
 *   R-2 the removed user can't even ask: tasks/get answers 403 at sign-in
 */
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { confirmKey } from "../../src/tasks";
import { callTool, mcpRequest } from "../mcp-client";
import { callConfirmed } from "../confirm-helpers";
import { addMember, connect, signUpUser } from "../oauth";
import { reportRow, waitForStage } from "../report-helpers";
import { CONFIRMATION_EVENT, LONG, TASKS_AND_FORMS, confirmAnswer, generate, taskCall, taskUpdate, waitForTask, type TaskJson } from "../task-helpers";
import { DIRECTIONS, pair, setupTwoCompanies, type TwoCompanies } from "./companies";

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("TaskIsolation");
}, 120_000);

const workflowStatus = async (id: string) => (await (await env.SALES_REPORT.get(id)).status()).status;

describe.each(DIRECTIONS)("%s", (direction) => {
  it("T-1. another company's task id is 'Task not found' on get, update and cancel, exactly like an unknown id", async () => {
    const { a, b } = pair(c, direction);
    // B's member starts an 18-month task: it waits for confirmation (alive and stable).
    const theirs = (await generate(b.member.conn.token, LONG)).result as unknown as TaskJson;
    await waitForStage(b, theirs.taskId, ["awaiting_confirmation"]);
    const unknownId = crypto.randomUUID();

    for (const token of [a.admin.conn.token, a.member.conn.token]) {
      const pairs = [
        [await taskCall(token, "tasks/get", theirs.taskId), await taskCall(token, "tasks/get", unknownId)],
        [
          await taskUpdate(token, theirs.taskId, { [confirmKey(theirs.taskId)]: confirmAnswer(true) }),
          await taskUpdate(token, unknownId, { [confirmKey(unknownId)]: confirmAnswer(true) }),
        ],
        [await taskCall(token, "tasks/cancel", theirs.taskId), await taskCall(token, "tasks/cancel", unknownId)],
      ] as const;
      for (const [other, unknown] of pairs) {
        expect(other.result).toBeUndefined();
        expect(other.error).toEqual({ code: -32602, message: "Task not found" });
        expect(other.error).toEqual(unknown.error);
      }
    }
    // Nothing moved in B: still waiting, not terminated, not confirmed.
    expect(await reportRow(b, theirs.taskId)).toMatchObject({ stage: "awaiting_confirmation", pages_read: 0 });
    // Still alive (the local test engine reports a waitForEvent as "running" or
    // "waiting"), and above all NOT terminated by the other company.
    expect(["running", "waiting"]).toContain(await workflowStatus(theirs.taskId));
    // Clean up: B's starter cancels its own task.
    expect((await taskCall(b.member.conn.token, "tasks/cancel", theirs.taskId)).error).toBeUndefined();
  }, 180_000);
});

describe("inside one company", () => {
  it("T-2. a teammate can't touch the starter's task; an admin can read and cancel it, but not answer it", async () => {
    const k = c.karachi;
    const teammate = await signUpUser("Task Teammate");
    await addMember(k.orgId, teammate.userId, "member");
    const teammateConn = await connect(teammate.cookie, k.orgId);

    const task = (await generate(k.member.conn.token, LONG)).result as unknown as TaskJson;
    await waitForStage(k, task.taskId, ["awaiting_confirmation"]);
    const notFound = { code: -32602, message: "Task not found" };

    expect((await taskCall(teammateConn.token, "tasks/get", task.taskId)).error).toEqual(notFound);
    expect((await taskUpdate(teammateConn.token, task.taskId, { [confirmKey(task.taskId)]: confirmAnswer(true) })).error).toEqual(notFound);
    expect((await taskCall(teammateConn.token, "tasks/cancel", task.taskId)).error).toEqual(notFound);

    // The admin may see it, but the confirmation is the starter's own answer.
    expect((await taskCall(k.admin.conn.token, "tasks/get", task.taskId)).result?.status).toBe("input_required");
    expect((await taskUpdate(k.admin.conn.token, task.taskId, { [confirmKey(task.taskId)]: confirmAnswer(true) })).error).toEqual(notFound);
    expect((await reportRow(k, task.taskId))?.stage).toBe("awaiting_confirmation");

    expect((await taskCall(k.admin.conn.token, "tasks/cancel", task.taskId)).error).toBeUndefined();
    expect(await workflowStatus(task.taskId)).toBe("terminated");
    expect((await reportRow(k, task.taskId))?.stage).toBe("cancelled");
  }, 180_000);
});

describe("authority while a task waits", () => {
  it("R-3 (step 16). an admin demoted to member loses the admin's view of a teammate's task on the very next call", async () => {
    const k = c.karachi;
    const boss = await signUpUser("Task Demoted Admin");
    await addMember(k.orgId, boss.userId, "admin");
    const bossConn = await connect(boss.cookie, k.orgId); // token issued while admin
    const task = (await generate(k.member.conn.token, LONG)).result as unknown as TaskJson;
    await waitForStage(k, task.taskId, ["awaiting_confirmation"]);

    // Control: as admin they can see the teammate's task.
    expect((await taskCall(bossConn.token, "tasks/get", task.taskId)).result?.status).toBe("input_required");

    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?").bind(k.orgId, boss.userId).run();

    // The SAME token: the role is read from D1 on every request, so it is a member now.
    const notFound = { code: -32602, message: "Task not found" };
    expect((await taskCall(bossConn.token, "tasks/get", task.taskId)).error).toEqual(notFound);
    expect((await taskCall(bossConn.token, "tasks/cancel", task.taskId)).error).toEqual(notFound);
    expect((await reportRow(k, task.taskId))?.stage).toBe("awaiting_confirmation");

    // Clean up as the starter.
    expect((await taskCall(k.member.conn.token, "tasks/cancel", task.taskId)).error).toBeUndefined();
  }, 180_000);

  it("R-1 and R-2. the starter is removed while the task waits in input_required: it is cancelled, not continued", async () => {
    const l = c.lahore; // enterprise database
    const starter = await signUpUser("Task Starter Removed");
    await addMember(l.orgId, starter.userId, "member");
    const conn = await connect(starter.cookie, l.orgId);

    const task = (await generate(conn.token, LONG)).result as unknown as TaskJson;
    expect(task.resultType).toBe("task");
    await waitForTask(conn.token, task.taskId, ["input_required"]);

    // An admin removes the starter while the task waits for their answer.
    const removed = await callConfirmed(l.admin.conn.token, "remove_member", { email: starter.email });
    expect(removed.result?.isError, JSON.stringify(removed.result)).not.toBe(true);

    // R-2: the removed user's own calls are refused at sign-in (403), before any task code runs.
    const refused = await mcpRequest(conn.token, "tasks/get", { taskId: task.taskId }, task.taskId, TASKS_AND_FORMS);
    expect(refused.status).toBe(403);

    // The answer still arrives (sent just before the removal landed): the
    // Workflow re-checks the starter right now and cancels instead of reading.
    await (await env.SALES_REPORT.get(task.taskId)).sendEvent({
      type: CONFIRMATION_EVENT,
      payload: { orgId: l.orgId, userId: starter.userId, accept: true },
    });
    const row = await waitForStage(l, task.taskId, ["cancelled", "reading", "awaiting_approval"]);
    expect(row).toMatchObject({ stage: "cancelled", pages_read: 0, summary: null, published_at: null });
    expect(row.refused_reason).toBe("the person who started it was removed from the company while it waited for confirmation");

    // The admin sees a cancelled task with that reason.
    const seen = (await taskCall(l.admin.conn.token, "tasks/get", task.taskId)).result!;
    expect(seen).toMatchObject({ status: "cancelled", statusMessage: row.refused_reason });
  }, 180_000);
});
