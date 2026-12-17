/**
 * Step 08, Phase D: search_sales_policy and find_products (README prompt 5),
 * called through the real MCP endpoint with real tokens, with the TEST
 * embedder (no network). These tests check the plumbing, the citations, the
 * threshold and isolation; Phase G measures how well bge-m3 ranks.
 *
 * Setup: Karachi Traders (shared) and Lahore Supplies (enterprise) with their
 * real policies loaded by embedCompany, plus "Empty", a company with no data.
 *
 *   S1 Karachi: a discount question cites (discounts, 1), "10 percent"
 *   S2 the SAME question from Lahore (enterprise): its own rule, "15 percent"
 *   S3 an off-topic question abstains with the fixed message
 *   S4 Empty asking one of Lahore's rules word for word = S3's bytes
 *   S5 find_products: Karachi's rice first; an off-topic description finds 0
 *   S6 Empty asking Lahore's product description word for word = S5's no-match bytes
 *   S7 bad inputs are refused, and both tools are read-only
 *   S8 a passage stored under ANOTHER model is never compared or returned
 */
import { beforeAll, describe, expect, it } from "vitest";
import { embedCompany } from "../scripts/embed-company.ts";
import { parsePolicy, type PolicyDocument } from "../scripts/policies.ts";
import { ABSTAIN_MESSAGE, NO_MATCH_MESSAGE, THRESHOLD } from "../src/search";
import { hashEmbedder, testEmbed } from "../src/test-embedder";
import { callTool, mcpRequest, type RpcResult, type ToolResult } from "./mcp-client";
import { connectNewUser, type Connection } from "./oauth";
import { withOwnerDb, withOwnerTenant } from "./owner-db";
import { setupTwoCompanies, type TwoCompanies } from "./tenancy/companies";

const raw = import.meta.glob<string>("../policies/*/*.md", { query: "?raw", import: "default", eager: true });
function policies(folder: "karachi-traders" | "lahore-supplies"): PolicyDocument[] {
  return Object.keys(raw)
    .filter((p) => p.includes(`/policies/${folder}/`))
    .sort()
    .map((p) => parsePolicy(p.split("/").pop()!, raw[p]!));
}

interface Passage {
  document_id: string;
  line: number;
  content: string;
  similarity: number;
}

let c: TwoCompanies;
let empty: Connection;
beforeAll(async () => {
  c = await setupTwoCompanies("Search");
  await withOwnerDb((db) => embedCompany(db, c.karachi.orgId, policies("karachi-traders"), hashEmbedder()), c.karachi.binding);
  await withOwnerDb((db) => embedCompany(db, c.lahore.orgId, policies("lahore-supplies"), hashEmbedder()), c.lahore.binding);
  empty = await connectNewUser("Empty Search");
}, 240_000);

const textOf = (res: RpcResult<ToolResult>) => res.result?.content[0]?.text ?? res.error?.message ?? "";
const refused = (res: RpcResult<ToolResult>) => res.error !== undefined || res.result?.isError === true;
const search = (token: string, question: string) => callTool(token, "search_sales_policy", { question });
const passagesOf = (res: RpcResult<ToolResult>) => (res.result?.structuredContent?.passages ?? []) as Passage[];

const DISCOUNT_QUESTION = "Can a salesperson give a discount on an order without approval?";
const OFF_TOPIC = "What time does the cricket match start tomorrow?";

describe("search_sales_policy", () => {
  it("S1. Karachi (shared): a discount question cites (discounts, line 1), 10 percent", async () => {
    const res = await search(c.karachi.admin.conn.token, DISCOUNT_QUESTION);
    expect(res.result?.isError, textOf(res)).not.toBe(true);
    const sc = res.result?.structuredContent;
    expect(sc?.abstained).toBe(false);
    expect(sc?.message).toBeNull();
    expect(sc?.threshold).toBe(THRESHOLD);
    const passages = passagesOf(res);
    console.log(`[report] S1 ${passages.map((p) => `${p.document_id}:${p.line}=${p.similarity}`).join(" ")}`);
    expect(passages.length).toBeGreaterThanOrEqual(1);
    expect(passages.length).toBeLessThanOrEqual(3);
    expect(passages[0]).toMatchObject({ document_id: "discounts", line: 1 });
    expect(passages[0]!.content).toContain("10 percent");
    for (const p of passages) expect(p.similarity).toBeGreaterThanOrEqual(THRESHOLD);
    expect(passages.map((p) => p.similarity)).toEqual([...passages.map((p) => p.similarity)].sort((x, y) => y - x));
    expect(textOf(res)).toContain("discounts, line 1");
  });

  it("S2. the SAME question from Lahore (enterprise) gets Lahore's own rule, 15 percent", async () => {
    const res = await search(c.lahore.admin.conn.token, DISCOUNT_QUESTION);
    expect(res.result?.isError, textOf(res)).not.toBe(true);
    const passages = passagesOf(res);
    console.log(`[report] S2 ${passages.map((p) => `${p.document_id}:${p.line}=${p.similarity}`).join(" ")}`);
    expect(passages[0]).toMatchObject({ document_id: "discounts", line: 1 });
    expect(passages[0]!.content).toContain("15 percent");
    expect(JSON.stringify(res.result)).not.toContain("10 percent"); // Karachi's limit never shows
  });

  it("S3. an off-topic question abstains with the fixed message and no passages", async () => {
    const res = await search(c.karachi.admin.conn.token, OFF_TOPIC);
    expect(res.result?.isError, textOf(res)).not.toBe(true);
    expect(res.result?.structuredContent).toEqual({ abstained: true, message: ABSTAIN_MESSAGE, threshold: THRESHOLD, passages: [] });
    expect(textOf(res)).not.toContain("cricket"); // the question is never echoed
  });

  it("S4. a company with no policies asking one of Lahore's rules word for word gets S3's exact bytes", async () => {
    const lahoreRule = "A branch manager may approve up to 20 percent on orders above PKR 500,000.";
    const fromEmpty = await search(empty.token, lahoreRule);
    const offTopic = await search(c.karachi.admin.conn.token, OFF_TOPIC);
    expect(fromEmpty.result?.isError, textOf(fromEmpty)).not.toBe(true);
    expect(fromEmpty.result).toEqual(offTopic.result);
  });
});

describe("find_products", () => {
  it("S5. Karachi's rice comes first; an off-topic description finds nothing", async () => {
    const res = await callTool(c.karachi.admin.conn.token, "find_products", { description: "long grain rice in a 5 kg bag" });
    expect(res.result?.isError, textOf(res)).not.toBe(true);
    const products = (res.result?.structuredContent?.products ?? []) as Array<{ name: string; similarity: number }>;
    console.log(`[report] S5 ${products.map((p) => `${p.name}=${p.similarity}`).join(" ")}`);
    expect(products[0]?.name).toBe(c.karachi.productName);
    for (const p of products) expect(p.similarity).toBeGreaterThanOrEqual(THRESHOLD);
    expect(res.result?.structuredContent?.found).toBe(products.length);

    const none = await callTool(c.karachi.admin.conn.token, "find_products", { description: "weather for the cricket match" });
    expect(none.result?.isError, textOf(none)).not.toBe(true);
    expect(none.result?.structuredContent).toEqual({ found: 0, message: NO_MATCH_MESSAGE, threshold: THRESHOLD, products: [] });
  });

  it("S6. a company with no products asking Lahore's description word for word gets the same no-match bytes", async () => {
    const fromEmpty = await callTool(empty.token, "find_products", { description: `${c.lahore.marker} Long grain rice in a 5 kg bag.` });
    const offTopic = await callTool(c.karachi.admin.conn.token, "find_products", { description: "weather for the cricket match" });
    expect(fromEmpty.result?.isError, textOf(fromEmpty)).not.toBe(true);
    expect(fromEmpty.result).toEqual(offTopic.result);
  });
});

describe("inputs, annotations and the model guard", () => {
  it("S7. bad inputs are refused, and both tools are read-only", async () => {
    const token = c.karachi.admin.conn.token;
    const bad: Array<[string, Record<string, unknown>]> = [
      ["search_sales_policy", { question: "" }],
      ["search_sales_policy", { question: "   " }],
      ["search_sales_policy", { question: "x".repeat(501) }],
      ["search_sales_policy", { question: "discounts", orgId: c.lahore.orgId }],
      ["find_products", { description: "" }],
      ["find_products", { description: "x".repeat(301) }],
      ["find_products", { description: "rice", limit: 0 }],
      ["find_products", { description: "rice", limit: 11 }],
      ["find_products", { description: "rice", orgId: c.lahore.orgId }],
    ];
    for (const [tool, args] of bad) {
      const res = await callTool(token, tool, args);
      expect(refused(res), `${tool} ${JSON.stringify(args).slice(0, 80)}`).toBe(true);
    }

    const list = await mcpRequest<{ tools: Array<{ name: string; annotations?: Record<string, boolean> }> }>(token, "tools/list", {});
    for (const name of ["search_sales_policy", "find_products"]) {
      const t = (list.result?.tools ?? []).find((x) => x.name === name);
      expect(t?.annotations, name).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    }
  });

  it("S8. a passage stored under another model is never returned, even for its exact text", async () => {
    const text = "Pallets of mineral water ship only on Mondays.";
    await withOwnerTenant(c.karachi.orgId, async (db) => {
      await db.query(
        "INSERT INTO public.policy_documents (org_id, document_id, title, embedding_model) VALUES ($1, 'shipping', 'Shipping', 'other-model')",
        [c.karachi.orgId],
      );
      await db.query(
        "INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, 'shipping', 1, $2, $3::vector)",
        [c.karachi.orgId, text, `[${testEmbed(text).join(",")}]`],
      );
    }, c.karachi.binding);

    const res = await search(c.karachi.admin.conn.token, text);
    expect(res.result?.isError, textOf(res)).not.toBe(true);
    expect(passagesOf(res).map((p) => p.document_id)).not.toContain("shipping");
    expect(JSON.stringify(res.result)).not.toContain("Pallets");
  });
});
