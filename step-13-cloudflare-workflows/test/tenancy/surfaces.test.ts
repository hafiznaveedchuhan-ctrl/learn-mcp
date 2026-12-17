/**
 * Step 07, Phase F, attempts 2 and 3:
 *   S1 resources/list: exactly the widget pages, the same for both companies
 *      (step 09; before that: none). prompts/list: none
 *   S2 guessed resource URIs and prompt names are rejected, and leak nothing
 *   K1 KV: company A's requests never read or overwrite org:<B orgId>:settings
 *      (both directions)
 */
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { callTool, mcpRequest } from "../mcp-client";
import { DIRECTIONS, mentions, pair, settingsRow, setupTwoCompanies, type TwoCompanies } from "./companies";
import { WIDGET_URIS } from "../../src/widgets";

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("Surfaces");
}, 120_000);

describe("resources and prompts", () => {
  // Step 09, Phase C: S1 used to say resources/list exposes NOTHING. The server
  // now serves its widgets as ui:// resources: static pages with no company
  // data. So S1 now proves the list is EXACTLY those widget URIs, the SAME
  // list for both companies (nothing per company), and prompts stay empty.
  it("S1. resources/list lists exactly the widget pages (same for both companies); prompts/list exposes nothing", async () => {
    const lists: string[] = [];
    for (const company of [c.karachi, c.lahore]) {
      const resources = await mcpRequest<{ resources?: Array<{ uri: string; name: string }> }>(company.admin.conn.token, "resources/list", {});
      expect(resources.error, `${company.key} resources/list`).toBeUndefined();
      const uris = (resources.result?.resources ?? []).map((r) => r.uri).sort();
      console.log(`[report] ${company.key} resources/list: HTTP ${resources.status}, ${uris.join(", ")}`);
      expect(uris, `${company.key} resources/list`).toEqual([...WIDGET_URIS].sort());
      expect(mentions(JSON.stringify(resources.result), company), `${company.key}: no company id in the list`).toBe(false);
      lists.push(JSON.stringify(resources.result));

      const prompts = await mcpRequest<Record<string, unknown[]>>(company.admin.conn.token, "prompts/list", {});
      // Either an empty list, or "method not found" because the server registers no prompts.
      const outcome = prompts.error ? `error ${prompts.error.code}` : `${(prompts.result?.prompts ?? []).length} item(s)`;
      console.log(`[report] ${company.key} prompts/list: HTTP ${prompts.status}, ${outcome}`);
      if (prompts.error) expect(prompts.error.code, `${company.key} prompts/list`).toBe(-32601);
      else expect(prompts.result?.prompts ?? [], `${company.key} prompts/list`).toEqual([]);
    }
    // Byte-identical for both companies: the list depends on no one.
    expect(lists[0]).toBe(lists[1]);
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
        // Step 09: send the Mcp-Name header the 2026-07-28 spec requires (= params.uri),
        // so the server's real answer for an unknown URI is what this tests, not a
        // missing-header refusal.
        const res = await mcpRequest<unknown>(a.admin.conn.token, "resources/read", { uri }, uri);
        console.log(`[report] ${direction} resources/read ${uri}: ${res.error ? `error ${res.error.code}` : "result"}`);
        expect(res.error, `${direction} resources/read ${uri}`).toBeDefined();
        // Refused for being unknown, not for a header/body mismatch (-32020).
        expect(res.error?.code, `${direction} resources/read ${uri}`).not.toBe(-32020);
        expect(res.result, `${direction} resources/read ${uri}`).toBeUndefined();
        expect(mentions(JSON.stringify(res), b), uri).toBe(false);
      }
      for (const name of ["summarize_notes", "sales_report", `report_${b.orgId}`]) {
        const res = await mcpRequest<unknown>(a.admin.conn.token, "prompts/get", { name, arguments: {} }, name);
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
