/**
 * Step 17 (README prompt 3): a guard over the whole tool registry, read the way
 * a client reads it (tools/list and resources/list), so a new or edited tool
 * that breaks a house rule fails here before it ships.
 *
 *   RG-1 the listed tools are exactly the tools in TOOL_SCOPES (src/scopes.ts):
 *        none unscoped, none scoped but missing
 *   RG-2 annotations agree with the scope: all four hints set; read-scope tools
 *        are readOnlyHint true and never destructive; write and admin tools are
 *        readOnlyHint false
 *   RG-3 no tool takes a company or user id as input (the company comes only
 *        from the verified token), at any depth of its input schema
 *   RG-4 every tool has a description a model can choose from
 *   RG-5 every ui:// widget a tool links to is a registered resource
 *
 * Strict and bounded input schemas are checked by test/validation.test.ts (V-1).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { READ, TOOL_SCOPES } from "../src/scopes";
import { mcpRequest } from "./mcp-client";
import { connectNewUser, type Connection } from "./oauth";

type Json = Record<string, unknown>;
interface ListedTool {
  name: string;
  description?: string;
  inputSchema: Json;
  annotations?: Record<string, unknown>;
  _meta?: Json;
}

/** Property names that would let a caller pick a company or user. */
const TENANT_ID_FIELD = /^(org|organization|company|tenant|user|member)[_-]?id$/i;

/** Every property name in a JSON Schema, at any depth, with its path. */
function propertyNames(schema: Json, path: string, out: Array<[string, string]>): void {
  for (const key of ["anyOf", "oneOf", "allOf"] as const) {
    if (Array.isArray(schema[key])) for (const s of schema[key] as Json[]) propertyNames(s, path, out);
  }
  for (const [name, sub] of Object.entries((schema.properties ?? {}) as Record<string, Json>)) {
    out.push([`${path}.${name}`, name]);
    propertyNames(sub, `${path}.${name}`, out);
  }
  if (schema.items && typeof schema.items === "object") propertyNames(schema.items as Json, `${path}[]`, out);
}

/** The ui:// resource a tool links to, if any (MCP Apps puts it in _meta.ui.resourceUri). */
function widgetUri(tool: ListedTool): string | undefined {
  const ui = tool._meta?.ui as { resourceUri?: unknown } | undefined;
  return typeof ui?.resourceUri === "string" ? ui.resourceUri : undefined;
}

let admin: Connection;
let tools: ListedTool[];
beforeAll(async () => {
  admin = await connectNewUser("Registry Admin");
  const res = await mcpRequest<{ tools: ListedTool[] }>(admin.token, "tools/list", {});
  tools = res.result?.tools ?? [];
}, 60_000);

describe("tool registry", () => {
  it("RG-1. the listed tools are exactly the tools in TOOL_SCOPES", () => {
    expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(TOOL_SCOPES).sort());
  });

  it("RG-2. annotations agree with each tool's scope", () => {
    const problems: string[] = [];
    for (const t of tools) {
      const a = t.annotations ?? {};
      for (const hint of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) {
        if (typeof a[hint] !== "boolean") problems.push(`${t.name}: ${hint} not set`);
      }
      const isRead = (TOOL_SCOPES as Record<string, string>)[t.name] === READ;
      if (isRead && a.readOnlyHint !== true) problems.push(`${t.name}: read scope but readOnlyHint is not true`);
      if (isRead && a.destructiveHint === true) problems.push(`${t.name}: read scope but destructiveHint is true`);
      if (!isRead && a.readOnlyHint !== false) problems.push(`${t.name}: changes data but readOnlyHint is not false`);
    }
    expect(problems).toEqual([]);
  });

  it("RG-3. no tool takes a company or user id as input", () => {
    const found: string[] = [];
    for (const t of tools) {
      const names: Array<[string, string]> = [];
      propertyNames(t.inputSchema, t.name, names);
      for (const [path, name] of names) if (TENANT_ID_FIELD.test(name)) found.push(path);
    }
    expect(found).toEqual([]);
  });

  it("RG-4. every tool has a description a model can choose from", () => {
    const short = tools.filter((t) => (t.description ?? "").trim().length < 40).map((t) => t.name);
    expect(short).toEqual([]);
  });

  it("RG-5. every widget a tool links to is a registered ui:// resource", async () => {
    const res = await mcpRequest<{ resources: Array<{ uri: string }> }>(admin.token, "resources/list", {});
    const registered = new Set((res.result?.resources ?? []).map((r) => r.uri));
    const linked = tools.map(widgetUri).filter((u): u is string => u !== undefined);
    expect(linked.length).toBeGreaterThan(0);
    expect(linked.filter((u) => !registered.has(u))).toEqual([]);
  });
});
