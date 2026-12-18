/**
 * Step 08, Phase E: add_policy_document (README prompt 6), through the real
 * MCP endpoint with real tokens and the TEST embedder (no network).
 *
 * Setup: Karachi Traders (shared) and Lahore Supplies (enterprise), each with
 * the fixture's "discounts" document (2 passages, version 1).
 *
 *   A1 an admin adds "shipping": version 1, 3 passages; search cites (shipping, 2)
 *   A2 the same id again replaces it: version 2, the old rules gone
 *   A3 a member gets 403, and nothing is written
 *   A4 too large (51 rules, 25,001 characters, a 1,001-character rule): refused, nothing written
 *   A5 badly written documents: refused with the line number, nothing written
 *   A6 replacing Karachi's discounts leaves Lahore's untouched, and back (both tiers)
 *   A7 the input schema and the annotations
 *   A8 after a demotion to member, the very next call (same token) gets 403
 */
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { callTool, mcpRequest, type RpcResult, type ToolResult } from "./mcp-client";
import { callConfirmed, callConfirmedIfAsked } from "./confirm-helpers";
import { withOwnerTenant } from "./owner-db";
import { setupTwoCompanies, type Company, type TwoCompanies } from "./tenancy/companies";

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("Add");
}, 120_000);

const textOf = (res: RpcResult<ToolResult>) => res.result?.content[0]?.text ?? res.error?.message ?? "";
const refused = (res: RpcResult<ToolResult>) => res.error !== undefined || res.result?.isError === true;
const add = (token: string, document_id: string, text: string) => callTool(token, "add_policy_document", { document_id, text });

/** One document as stored: its version and passages (line order), or null. */
async function docState(company: Company, documentId: string) {
  return withOwnerTenant(
    company.orgId,
    async (db) => {
      const doc = await db.query<{ version: number; embedding_model: string }>(
        "SELECT version, embedding_model FROM public.policy_documents WHERE org_id = $1 AND document_id = $2",
        [company.orgId, documentId],
      );
      if (doc.rows.length === 0) return null;
      const passages = await db.query<{ line: number; content: string }>(
        "SELECT line, content FROM public.policy_passages WHERE org_id = $1 AND document_id = $2 ORDER BY line",
        [company.orgId, documentId],
      );
      return { version: doc.rows[0]!.version, model: doc.rows[0]!.embedding_model, passages: passages.rows };
    },
    company.binding,
  );
}

/** How many documents and passages the company has in total. */
async function totals(company: Company) {
  return withOwnerTenant(
    company.orgId,
    async (db) =>
      (
        await db.query<{ documents: number; passages: number }>(
          `SELECT (SELECT count(*) FROM public.policy_documents WHERE org_id = $1)::int AS documents,
                  (SELECT count(*) FROM public.policy_passages WHERE org_id = $1)::int AS passages`,
          [company.orgId],
        )
      ).rows[0]!,
    company.binding,
  );
}

const SHIPPING_V1 = [
  "# Shipping policy",
  "1. Orders placed before noon ship the same day.",
  "2. Deliveries inside Karachi are free above PKR 20,000.",
  "3. Customers can collect orders from the warehouse on Sundays.",
].join("\n");

const SHIPPING_V2 = ["# Shipping policy", "1. Every order ships within two working days.", "2. Deliveries are free above PKR 50,000."].join("\n");

describe("add_policy_document", () => {
  it("A1. an admin adds a new document: version 1, one passage per rule, and search cites it", async () => {
    const res = await add(c.karachi.admin.conn.token, "shipping", SHIPPING_V1);
    expect(res.result?.isError, textOf(res)).not.toBe(true);
    expect(res.result?.structuredContent).toEqual({
      document_id: "shipping",
      title: "Shipping policy",
      version: 1,
      passages: 3,
      model: "test-hash-bow-v1",
      replaced: false,
    });
    const stored = await docState(c.karachi, "shipping");
    expect(stored?.passages.map((p) => p.line)).toEqual([1, 2, 3]);
    expect(stored?.model).toBe("test-hash-bow-v1");

    const search = await callTool(c.karachi.admin.conn.token, "search_sales_policy", {
      question: "Are deliveries inside Karachi free above PKR 20,000?",
    });
    expect(search.result?.structuredContent?.abstained, textOf(search)).toBe(false);
    expect((search.result?.structuredContent?.passages as Array<{ document_id: string; line: number }>)[0]).toMatchObject({
      document_id: "shipping",
      line: 2,
    });
  });

  it("A2. the same document_id replaces the previous version: version 2, the old rules gone", async () => {
    const res = await callConfirmed(c.karachi.admin.conn.token, "add_policy_document", { document_id: "shipping", text: SHIPPING_V2 });
    expect(res.result?.isError, textOf(res)).not.toBe(true);
    expect(res.result?.structuredContent).toMatchObject({ version: 2, passages: 2, replaced: true });
    const stored = await docState(c.karachi, "shipping");
    expect(stored?.version).toBe(2);
    expect(stored?.passages.map((p) => p.content)).toEqual(["Every order ships within two working days.", "Deliveries are free above PKR 50,000."]);

    const search = await callTool(c.karachi.admin.conn.token, "search_sales_policy", { question: "Orders placed before noon ship the same day." });
    expect(JSON.stringify(search.result)).not.toContain("noon");
  });

  it("A3. a member gets 403, and nothing is written", async () => {
    const before = await totals(c.karachi);
    const res = await add(c.karachi.member.conn.token, "member-doc", "# Member doc\n1. A member tried this.");
    // Step 16: HTTP 403 insufficient_scope (no stockroom:admin), before the tool runs.
    expect(res.status).toBe(403);
    expect(res.result).toBeUndefined();
    expect(await docState(c.karachi, "member-doc")).toBeNull();
    expect(await totals(c.karachi)).toEqual(before);
  });

  it("A4. a document that is too large is refused with the limit, and nothing is written", async () => {
    const before = await totals(c.karachi);
    const many = ["# Big", ...Array.from({ length: 51 }, (_, i) => `${i + 1}. Rule number ${i + 1}.`)].join("\n");
    const huge = `# Huge\n1. ${"x".repeat(25_001)}`;
    const longRule = `# Long\n1. ${"y".repeat(1_001)}`;

    const r1 = await add(c.karachi.admin.conn.token, "big", many);
    const r2 = await add(c.karachi.admin.conn.token, "huge", huge);
    const r3 = await add(c.karachi.admin.conn.token, "long", longRule);
    expect(refused(r1)).toBe(true);
    expect(textOf(r1)).toContain("51 rules, and one call may hold at most 50");
    expect(refused(r2)).toBe(true);
    expect(textOf(r2)).toContain("25000");
    expect(refused(r3)).toBe(true);
    expect(textOf(r3)).toContain("long, line 2: rule 1 is longer than 1000 characters");
    expect(await totals(c.karachi)).toEqual(before);
  });

  it("A5. a badly written document is refused with the line number, and nothing is written", async () => {
    const before = await totals(c.karachi);
    const cases: Array<[string, string]> = [
      ["1. A rule with no title", "bad-doc, line 1: the first line must be the title"],
      ["# Title\n1. First\n3. Third", "bad-doc, line 3: rule 3 is out of order: expected rule 2"],
      ["# Title\n1. First\nThis line is not a rule", "bad-doc, line 3: every rule must be one line"],
    ];
    for (const [text, message] of cases) {
      const res = await add(c.karachi.admin.conn.token, "bad-doc", text);
      expect(refused(res), text).toBe(true);
      expect(textOf(res), text).toContain(message);
    }
    expect(await totals(c.karachi)).toEqual(before);
  });

  it("A6. replacing one company's discounts leaves the other company's untouched (shared <-> enterprise)", async () => {
    for (const [a, b] of [
      [c.karachi, c.lahore],
      [c.lahore, c.karachi],
    ] as const) {
      const bBefore = await docState(b, "discounts");
      const aBefore = await docState(a, "discounts");
      const res = await callConfirmedIfAsked(a.admin.conn.token, "add_policy_document", { document_id: "discounts", text: `# ${a.marker} discounts\n1. ${a.marker} gives no discounts this month.` });
      expect(res.result?.isError, textOf(res)).not.toBe(true);
      expect(res.result?.structuredContent?.version).toBe((aBefore?.version ?? 0) + 1);
      expect(await docState(b, "discounts")).toEqual(bBefore); // version and passages unchanged
      expect(JSON.stringify(await docState(b, "discounts"))).not.toContain(a.marker);
    }
    // Step 16: each replace is now two calls (confirmation, then the real call),
    // each with an audit row, for both companies. Measured alone: 73 s, so the
    // suite's 60 s default is too short for this one test.
  }, 150_000);

  it("A7. the input schema is strict, and the annotations say destructive, not idempotent", async () => {
    const token = c.karachi.admin.conn.token;
    const bad: Array<Record<string, unknown>> = [
      { document_id: "x-doc", text: "# T\n1. R", orgId: c.lahore.orgId },
      { document_id: "Bad Slug", text: "# T\n1. R" },
      { document_id: "-leading", text: "# T\n1. R" },
      { document_id: "x-doc", text: "   " },
    ];
    for (const args of bad) {
      expect(refused(await callTool(token, "add_policy_document", args)), JSON.stringify(args)).toBe(true);
    }
    expect(await docState(c.karachi, "x-doc")).toBeNull();

    const list = await mcpRequest<{ tools: Array<{ name: string; annotations?: Record<string, boolean> }> }>(token, "tools/list", {});
    const tool = (list.result?.tools ?? []).find((t) => t.name === "add_policy_document");
    expect(tool?.annotations).toEqual({ readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false });
  });

  // Last in this file: it demotes Karachi's admin.
  it("A8. after a demotion to member, the very next call with the same token gets 403", async () => {
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?")
      .bind(c.karachi.orgId, c.karachi.admin.user.userId)
      .run();
    const before = await totals(c.karachi);
    const res = await add(c.karachi.admin.conn.token, "after-demotion", "# Late\n1. Written after the demotion.");
    expect(res.result?.isError).toBe(true);
    expect(textOf(res)).toContain("403 Forbidden");
    expect(await totals(c.karachi)).toEqual(before);
  });
});
