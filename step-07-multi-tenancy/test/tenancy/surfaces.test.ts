/**
 * Step 07, Phase F, attempts 2 and 3:
 *   S1 resources/list and prompts/list: the server exposes NONE (for both companies)
 *   S2 guessed resource URIs and prompt names are rejected, and leak nothing
 *   K1 KV: company A's requests never read or overwrite org:<B orgId>:settings
 *      (both directions)
 */
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { callTool, mcpRequest } from "../mcp-client";
import { DIRECTIONS, mentions, pair, settingsRow, setupTwoCompanies, type TwoCompanies } from "./companies";

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("Surfaces");
}, 120_000);

describe("resources and prompts", () => {
  it("S1. resources/list and prompts/list expose nothing, for both companies", async () => {
    for (const company of [c.karachi, c.lahore]) {
      for (const [method, field] of [
        ["resources/list", "resources"],
        ["prompts/list", "prompts"],
      ] as const) {
        const res = await mcpRequest<Record<string, unknown[]>>(company.admin.conn.token, method, {});
        // Either an empty list, or "method not found" because the server registers no such capability.
        const outcome = res.error ? `error ${res.error.code}` : `${(res.result?.[field] ?? []).length} item(s)`;
        console.log(`[report] ${company.key} ${method}: HTTP ${res.status}, ${outcome}`);
        if (res.error) expect(res.error.code, `${company.key} ${method}`).toBe(-32601);
        else expect(res.result?.[field] ?? [], `${company.key} ${method}`).toEqual([]);
      }
    }
  });

  it("S2. guessed resource URIs and prompt names are rejected, and nothing of the other company leaks", async () => {
    for (const direction of DIRECTIONS) {
      const { a, b } = pair(c, direction);
      const uris = [
        "note://1",
        `note://${b.orgId}/1`,
        "order://K-0001",
        `order://${b.orgId}/K-0001`,
        "ui://settings",
        `org:${b.orgId}:settings`,
      ];
      for (const uri of uris) {
        const res = await mcpRequest<unknown>(a.admin.conn.token, "resources/read", { uri });
        expect(res.error, `${direction} resources/read ${uri}`).toBeDefined();
        expect(res.result, `${direction} resources/read ${uri}`).toBeUndefined();
        expect(mentions(JSON.stringify(res), b), uri).toBe(false);
      }
      for (const name of ["summarize_notes", "sales_report", `report_${b.orgId}`]) {
        const res = await mcpRequest<unknown>(a.admin.conn.token, "prompts/get", { name, arguments: {} });
        expect(res.error, `${direction} prompts/get ${name}`).toBeDefined();
        expect(res.result, `${direction} prompts/get ${name}`).toBeUndefined();
      }
    }
  });
});

describe.each(DIRECTIONS)("KV, %s", (direction) => {
  it("K1. A never reads or overwrites org:<B orgId>:settings", async () => {
    const { a, b } = pair(c, direction);
    const bKey = `org:${b.orgId}:settings`;
    const aKey = `org:${a.orgId}:settings`;

    // A SENTINEL in B's cache entry: a valid settings shape with a currency nobody uses.
    const sentinel = JSON.stringify({
      currency: "XBK",
      fiscal_year_start_month: 3,
      sales_threshold: 42,
      is_default: false,
      updated_at: `sentinel-${direction}`,
    });
    await env.SETTINGS_CACHE.put(bKey, sentinel);

    // A reads: its own values (from its own key or Neon), never B's sentinel.
    const got = (await callTool(a.admin.conn.token, "get_company_settings")).result?.structuredContent;
    expect(got?.currency).not.toBe("XBK");
    expect(got).toMatchObject({ ...(await settingsRow(a)) });

    // A writes: only A's key is cleared; B's entry is byte-for-byte the same.
    const upd = await callTool(a.admin.conn.token, "update_company_settings", { fiscal_year_start_month: direction === DIRECTIONS[0] ? 5 : 6 });
    expect(upd.result?.isError).not.toBe(true);
    expect(await env.SETTINGS_CACHE.get(aKey)).toBeNull();
    expect(await env.SETTINGS_CACHE.get(bKey)).toBe(sentinel);

    // And B's own request reads B's key: proof the sentinel sat in B's entry, untouched.
    const bGot = (await callTool(b.admin.conn.token, "get_company_settings")).result?.structuredContent;
    expect(bGot?.currency).toBe("XBK");
    await env.SETTINGS_CACHE.delete(bKey); // clean up: the next reads go back to Neon

    // Every key in the cache starts with a company.
    const { keys } = await env.SETTINGS_CACHE.list();
    for (const k of keys) expect(k.name, k.name).toMatch(/^org:[^:]+:settings$/);
  });
});
