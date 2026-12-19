/**
 * Step 16 (README prompt 5, SECURITY.md R9): every tool input is bounded.
 *
 *   V-1 a guard over tools/list: every input object rejects unknown fields,
 *       every string has a length limit, enum or pattern, every number a range
 *       and every array a maximum length. A new tool with a loose field fails
 *       here before it ships.
 *   V-2 bad inputs (too long, negative, wrong month, unknown field, too many
 *       rows) are refused with a clear message, and nothing is written.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { callTool, mcpRequest, type RpcResult, type ToolResult } from "./mcp-client";
import { connectNewUser, type Connection } from "./oauth";

type Json = Record<string, unknown>;

/** Every problem with one JSON Schema node, with its path. */
function looseFields(schema: Json, path: string, out: string[]): void {
  const type = schema.type;
  if (Array.isArray(schema.anyOf) || Array.isArray(schema.oneOf)) {
    for (const s of (schema.anyOf ?? schema.oneOf) as Json[]) looseFields(s, path, out);
    return;
  }
  if (type === "object") {
    if (schema.additionalProperties !== false) out.push(`${path}: object accepts unknown fields`);
    for (const [k, v] of Object.entries((schema.properties ?? {}) as Record<string, Json>)) looseFields(v, `${path}.${k}`, out);
  } else if (type === "string") {
    if (schema.maxLength === undefined && schema.enum === undefined && schema.pattern === undefined && schema.const === undefined) {
      out.push(`${path}: string without maxLength, enum or pattern`);
    }
  } else if (type === "number" || type === "integer") {
    const low = schema.minimum ?? schema.exclusiveMinimum;
    const high = schema.maximum ?? schema.exclusiveMaximum;
    if (low === undefined || high === undefined) out.push(`${path}: number without a minimum and maximum`);
  } else if (type === "array") {
    if (schema.maxItems === undefined) out.push(`${path}: array without maxItems`);
    if (schema.items && typeof schema.items === "object") looseFields(schema.items as Json, `${path}[]`, out);
  } else if (type === "boolean" || type === "null" || schema.enum !== undefined || schema.const !== undefined) {
    // bounded by nature
  } else {
    out.push(`${path}: no type (${JSON.stringify(schema).slice(0, 80)})`);
  }
}

let admin: Connection;
beforeAll(async () => {
  admin = await connectNewUser("Validation Admin");
}, 60_000);

const refused = (res: RpcResult<ToolResult>) => res.error !== undefined || res.result?.isError === true;
const textOf = (res: RpcResult<ToolResult>) => res.result?.content[0]?.text ?? res.error?.message ?? "";

describe("input bounds", () => {
  it("V-1. every tool's input schema is strict and bounded", async () => {
    const res = await mcpRequest<{ tools: Array<{ name: string; inputSchema: Json }> }>(admin.token, "tools/list", {});
    const tools = res.result?.tools ?? [];
    expect(tools.length).toBe(33); // step 20: + get_my_plan, upgrade_plan; step 19: + 3 dashboard tools
    const problems: string[] = [];
    for (const t of tools) looseFields(t.inputSchema, t.name, problems);
    expect(problems).toEqual([]);
  });

  it("V-2. out-of-range inputs are refused with a message, and nothing is written", async () => {
    const before = await callTool(admin.token, "list_orders", {});
    const cases: Array<[string, Json]> = [
      ["create_order", { customer_email: "x".repeat(300) + "@a.example", order_date: "2026-01-01", lines: [{ product: "P", quantity: 1 }] }],
      ["create_order", { customer_email: "a@a.example", order_date: "2026-13-01", lines: [{ product: "P", quantity: 1 }] }],
      ["create_order", { customer_email: "a@a.example", order_date: "2026-01-01", lines: [{ product: "P", quantity: -5 }] }],
      ["create_order", { customer_email: "a@a.example", order_date: "2026-01-01", lines: [{ product: "P", quantity: 1 }], org_id: "other" }],
      ["add_to_draft", { product: "P".repeat(101), quantity: 1 }],
      ["add_to_draft", { product: "P", quantity: 1001 }],
      ["list_orders", { limit: 100000 }],
      ["get_sales_summary", { from: "2026-1", to: "2026-02" }],
      ["update_company_settings", { sales_threshold: -1 }],
      ["invite_member", { email: "not-an-email", role: "member" }],
      ["invite_member", { email: "a@a.example", role: "owner" }],
      ["search_sales_policy", { question: "q".repeat(5000) }],
      ["bulk_import_orders", { csv: "x".repeat(2_000_000) }],
    ];
    for (const [tool, args] of cases) {
      const res = await callTool(admin.token, tool, args);
      expect(refused(res), `${tool} ${JSON.stringify(args).slice(0, 80)}`).toBe(true);
      expect(textOf(res).length, tool).toBeGreaterThan(0);
    }
    const after = await callTool(admin.token, "list_orders", {});
    expect(after.result?.structuredContent).toEqual(before.result?.structuredContent);
  }, 120_000);
});
