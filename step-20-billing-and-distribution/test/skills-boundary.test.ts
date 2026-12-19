/**
 * Step 10, Phase E: tools vs. skills (README prompt 6). Pins the split so it can't drift.
 *
 *   E-1 no tool description holds a multi-tool procedure: no sentence chains two OTHER
 *       tools with "then", and none describes the monthly review (that lives in the skill)
 *   E-2 every per-call rule stays in its tool's description, because a client that never
 *       loads the skill still sees the descriptions: limits, admin-only, confirm first
 *   E-3 the monthly-sales-review skill drives only read-only tools; writers appear only
 *       in its "Don't call" rule
 */
import { beforeAll, describe, expect, it } from "vitest";
import { mcpRequest } from "./mcp-client";
import { connectNewUser, type Connection } from "./oauth";
import { PLAYBOOK_MAX_CHARS, PLAYBOOK_MAX_LINES } from "../src/playbook";
import monthlySalesReviewMd from "../skills/monthly-sales-review/SKILL.md?raw";

type Tool = { name: string; title?: string; description?: string; annotations?: { readOnlyHint?: boolean } };

let me: Connection;
let tools: Tool[];
beforeAll(async () => {
  me = await connectNewUser("Boundary Reader");
  const res = await mcpRequest<{ tools: Tool[] }>(me.token, "tools/list", {});
  expect(res.error).toBeUndefined();
  tools = res.result?.tools ?? [];
}, 120_000);

const describeOf = (name: string) => tools.find((t) => t.name === name)?.description ?? "";

describe("tools vs. skills (Phase E)", () => {
  it("E-1. no description holds a multi-tool procedure; the monthly review lives only in the skill", () => {
    const names = tools.map((t) => t.name);
    expect(names.length).toBe(33); // step 20: + get_my_plan, upgrade_plan; step 19: + 3 dashboard tools; step 11: + 4 draft tools; step 12: + 2 import tools; step 13: + 3 report tools; step 14: + generate_sales_report; step 15: + list_recent_events
    for (const tool of tools) {
      const text = tool.description ?? "";
      expect(text.toLowerCase(), `${tool.name} must not describe the monthly review`).not.toMatch(/monthly[- ]sales[- ]review|monthly review/);
      const others = names.filter((n) => n !== tool.name);
      // One sentence at a time: "<other A> ... then ... <other B>" is a procedure and belongs in a skill.
      for (const sentence of text.split(/(?<=\.)\s+/)) {
        const named = others.filter((n) => sentence.includes(n));
        if (named.length >= 2) expect(sentence, `${tool.name} chains ${named.join(", ")}`).not.toMatch(/\bthen\b/i);
      }
    }
  });

  it("E-2. every per-call rule stays in its tool's description", () => {
    const order = describeOf("create_order");
    expect(order).toContain("1 to 20");
    expect(order).toContain("1 to 1000");
    expect(order.toLowerCase()).toContain("confirm");

    const playbook = describeOf("update_company_playbook");
    expect(playbook).toContain(`${PLAYBOOK_MAX_CHARS} characters`);
    expect(playbook).toContain(`${PLAYBOOK_MAX_LINES} lines`);
    expect(playbook).toContain("data");

    const adminOnly = tools.filter((t) => (t.title ?? "").includes("(admins only)"));
    expect(adminOnly.map((t) => t.name).sort()).toEqual(
      ["add_policy_document", "approve_report", "bulk_import_orders", "invite_member", "remove_member", "update_company_playbook", "update_company_settings"].sort(),
    );
    for (const t of adminOnly) {
      expect(t.description, `${t.name} says admin-only`).toMatch(/Only company\s+admins/);
      expect(t.description?.toLowerCase(), `${t.name} says confirm first`).toContain("confirm");
    }
  });

  it("E-3. the skill drives only read-only tools; writers appear only in its \"Don't call\" rule", () => {
    const byName = new Map(tools.map((t) => [t.name, t]));
    const lines = monthlySalesReviewMd.split("\n");
    const dontCall = lines.filter((l) => l.includes("Don't call"));
    expect(dontCall.length, "the skill keeps its Don't-call rule").toBeGreaterThan(0);
    const used = new Set<string>();
    for (const line of lines.filter((l) => !l.includes("Don't call"))) {
      for (const m of line.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)) if (byName.has(m[1]!)) used.add(m[1]!);
    }
    expect([...used].sort()).toEqual(expect.arrayContaining(["get_company_settings", "get_sales_summary", "list_orders"]));
    for (const name of used) expect(byName.get(name)?.annotations?.readOnlyHint, `${name} is read-only`).toBe(true);
    for (const line of dontCall) {
      for (const m of line.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)) {
        if (byName.has(m[1]!)) expect(byName.get(m[1]!)?.annotations?.readOnlyHint, `${m[1]} in Don't call is a writer`).toBe(false);
      }
    }
  });
});
