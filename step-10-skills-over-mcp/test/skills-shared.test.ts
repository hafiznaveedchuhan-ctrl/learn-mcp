/**
 * Step 10, Phase C: the shared monthly-sales-review skill (Skills over MCP).
 *
 *   SK-1 skills/list shows it to BOTH companies, every result cached "private" with ttlMs 0
 *   SK-2 skills/get and resources/read return the SAME bytes to both companies,
 *        exactly the bundled SKILL.md, with no company id in them
 *   SK-3 every tool the skill names exists in tools/list (a renamed tool breaks this test)
 *   SK-4 the skill passes the SDK's rules: name = folder, description <= 1024, within SKILL_LIMITS
 *
 * The company comes only from each caller's token; no request here names a company.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { SKILL_LIMITS, skillEntry } from "@modelcontextprotocol/server/ext/skills";
import { mcpRequest } from "./mcp-client";
import { mentions, setupTwoCompanies, type TwoCompanies } from "./tenancy/companies";
import monthlySalesReviewMd from "../skills/monthly-sales-review/SKILL.md?raw";

const SKILL_URI = "skill://monthly-sales-review/SKILL.md";

type SkillJson = { uri: string; frontmatter: { name: string; description: string }; resources: Array<{ uri: string; digest: string; size: number }> | "dynamic" };
type ListResult = { skills: SkillJson[]; cacheScope: string; ttlMs: number };
type GetResult = { skill: SkillJson; cacheScope: string; ttlMs: number };
type ReadResult = { contents: Array<{ uri: string; text?: string; mimeType?: string }> };

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("SkillsShared");
}, 120_000);

describe("the shared monthly-sales-review skill", () => {
  it("SK-1. skills/list shows it to both companies, cached private with ttlMs 0", async () => {
    for (const company of [c.karachi, c.lahore]) {
      const res = await mcpRequest<ListResult>(company.admin.conn.token, "skills/list", {});
      expect(res.error, `${company.key} skills/list`).toBeUndefined();
      expect(res.result?.cacheScope, company.key).toBe("private");
      expect(res.result?.ttlMs, company.key).toBe(0);
      const shared = res.result?.skills.find((s) => s.uri === SKILL_URI);
      expect(shared?.frontmatter.name, company.key).toBe("monthly-sales-review");
      expect(mentions(JSON.stringify(shared), company === c.karachi ? c.lahore : c.karachi), company.key).toBe(false);
    }
  });

  it("SK-2. skills/get and resources/read: the same bytes for both companies, exactly the bundled file", async () => {
    const seen: string[] = [];
    for (const company of [c.karachi, c.lahore]) {
      const got = await mcpRequest<GetResult>(company.admin.conn.token, "skills/get", { uri: SKILL_URI }, SKILL_URI);
      expect(got.error, `${company.key} skills/get`).toBeUndefined();
      expect(got.result?.cacheScope, company.key).toBe("private");
      const read = await mcpRequest<ReadResult>(company.admin.conn.token, "resources/read", { uri: SKILL_URI }, SKILL_URI);
      expect(read.error, `${company.key} resources/read`).toBeUndefined();
      const text = read.result?.contents[0]?.text;
      expect(text, company.key).toBe(monthlySalesReviewMd);
      for (const other of [c.karachi, c.lahore]) {
        expect(mentions(JSON.stringify(got.result) + (text ?? ""), other), `${company.key}: no company id`).toBe(false);
      }
      seen.push(JSON.stringify(got.result?.skill) + text);
    }
    expect(seen[0]).toBe(seen[1]);
  });

  it("SK-3. every tool the skill names exists on the server", async () => {
    const tools = await mcpRequest<{ tools: Array<{ name: string }> }>(c.karachi.admin.conn.token, "tools/list", {});
    const names = new Set((tools.result?.tools ?? []).map((t) => t.name));
    // Tool names are written in backticks as verb_noun words, e.g. `get_sales_summary`.
    // Field names in backticks (`next_cursor`, `from`) are not tools, so only verb-first words count.
    const verb = "(?:get|list|create|update|open|search|find|add|invite|remove|answer|compare|describe)";
    const named = [...new Set([...monthlySalesReviewMd.matchAll(new RegExp("`(" + verb + "(?:_[a-z]+)+)`", "g"))].map((m) => m[1]!))];
    expect(named).toEqual(expect.arrayContaining(["get_sales_summary", "list_orders", "get_company_settings"]));
    for (const name of named) expect(names.has(name), `the skill names ${name}`).toBe(true);
  });

  it("SK-4. it passes the SDK's skill rules: name = folder, short description, within the limits", async () => {
    const entry = await skillEntry("monthly-sales-review", { "SKILL.md": monthlySalesReviewMd });
    expect(entry.uri).toBe(SKILL_URI);
    expect(entry.frontmatter.name).toBe("monthly-sales-review");
    expect(entry.frontmatter.description.length).toBeLessThanOrEqual(1024);
    const resources = entry.resources === "dynamic" ? [] : entry.resources;
    expect(resources.length).toBeLessThanOrEqual(SKILL_LIMITS.files);
    expect(resources.reduce((sum, r) => sum + r.size, 0)).toBeLessThanOrEqual(SKILL_LIMITS.bytes);
  });
});
