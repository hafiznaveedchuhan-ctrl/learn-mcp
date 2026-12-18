/**
 * Step 16 (SECURITY.md R11): the per-user write limit also covers the protocol
 * methods that change something, not only the write tools.
 *
 *   LI-1 after a full minute of writes, events/subscribe, events/unsubscribe,
 *        tasks/update and tasks/cancel are refused with the same "Rate limit
 *        reached" text (JSON-RPC -32600), before they look at their input
 *   LI-2 read methods (tasks/get, events/list) are not limited
 */
import { describe, expect, it } from "vitest";
import { WRITE_LIMIT } from "../src/user-state";
import { callTool, mcpRequest } from "./mcp-client";
import { connectNewUser } from "./oauth";
import { taskCall, taskUpdate } from "./task-helpers";

describe("write limit on protocol methods", () => {
  it("LI-1 and LI-2. write methods are refused after the limit; reads still work", async () => {
    const user = await connectNewUser("Limits User"); // nobody else writes as this user
    // Each first call counts as a write call and only asks for confirmation.
    // All at once, so they land inside one window even when each call is slow
    // (every write tool call also writes an audit row in Neon).
    const writes = await Promise.all(Array.from({ length: WRITE_LIMIT }, () => callTool(user.token, "clear_draft", {})));
    for (const [i, res] of writes.entries()) expect(res.result?.structuredContent?.confirmation_required, `write ${i + 1}`).toBe(true);

    const delivery = { mode: "webhook", url: "https://hooks.stockroom-test.com/limits", secret: "whsec_irrelevant" };
    const unknownTask = crypto.randomUUID();
    const refusals = [
      await mcpRequest(user.token, "events/subscribe", { name: "order.created", arguments: {}, delivery, cursor: null }, "order.created"),
      await mcpRequest(user.token, "events/unsubscribe", { name: "order.created", arguments: {}, delivery }, "order.created"),
      await taskUpdate(user.token, unknownTask, {}),
      await taskCall(user.token, "tasks/cancel", unknownTask),
    ];
    for (const [i, res] of refusals.entries()) {
      expect(res.error?.code, `refusal ${i}`).toBe(-32600);
      expect(res.error?.message, `refusal ${i}`).toMatch(/Rate limit reached/);
    }

    // Reads are never limited: the unknown task is simply "not found".
    expect((await taskCall(user.token, "tasks/get", unknownTask)).error?.message).toBe("Task not found");
    const list = await mcpRequest(user.token, "events/list", {});
    expect(list.error).toBeUndefined();
  }, 120_000);
});
