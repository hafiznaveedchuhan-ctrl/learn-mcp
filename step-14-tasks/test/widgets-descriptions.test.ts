/**
 * Step 09, Phase F: the descriptions that let the model pick the right screen
 * (phase-F-plan.txt). The model chooses a widget only through tool names and
 * descriptions, so this test pins the wording that matters:
 *
 *   F-T1 each widget tool names its OWN screen word (TABLE, CHART, FORM) and not
 *        the others', points to its sibling tools, and the two tools that
 *        overlap them (create_order, answer_business_question) point to the
 *        widget tool; every description stays short.
 *
 * Wording can be checked here; WHICH tool a model picks can only be seen in a
 * real host (the test prompts in phase-F-plan.txt, tried in Phase H).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { mcpRequest } from "./mcp-client";
import { connectNewUser, type Connection } from "./oauth";

let me: Connection;
beforeAll(async () => {
  me = await connectNewUser("Description Reader");
}, 120_000);

describe("widget tool descriptions (Phase F)", () => {
  it("F-T1. each widget tool names its own screen and points to its siblings; overlapping tools point to the widgets", async () => {
    const res = await mcpRequest<{ tools: Array<{ name: string; description?: string }> }>(me.token, "tools/list", {});
    expect(res.error).toBeUndefined();
    const description = new Map((res.result?.tools ?? []).map((t) => [t.name, t.description ?? ""]));

    const screens: Array<[tool: string, own: string, siblings: string[]]> = [
      ["list_orders", "TABLE", ["get_sales_summary", "open_order_form"]],
      ["get_sales_summary", "CHART", ["list_orders", "open_order_form"]],
      ["open_order_form", "FORM", ["create_order", "list_orders"]],
    ];
    const words = screens.map(([, own]) => own);
    for (const [tool, own, siblings] of screens) {
      const text = description.get(tool) ?? "";
      // Case-sensitive on purpose: the capital word is the screen; lower-case "a chart" in a pointer is fine.
      expect(text, `${tool} names its screen`).toContain(own);
      for (const other of words.filter((w) => w !== own)) expect(text, `${tool} must not claim ${other}`).not.toContain(other);
      for (const sibling of siblings) expect(text, `${tool} points to ${sibling}`).toContain(sibling);
    }

    expect(description.get("create_order")).toContain("open_order_form");
    expect(description.get("answer_business_question")).toContain("get_sales_summary");

    for (const [tool, text] of description) expect(text.length, `${tool} description length`).toBeLessThan(1500);
  });
});
