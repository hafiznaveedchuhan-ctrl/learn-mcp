/**
 * Tenant isolation and roles. Every user here signs in through the REAL OAuth
 * flow (test/oauth.ts), so their identity comes from a verified token, exactly
 * as it does for Claude and ChatGPT.
 */
import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { workersCimdFetch } from "../src/cimd-fetch";
import { BASE, MCP_URL, addMember, connect, createCompany, signUpUser, type Connection } from "./oauth";

const PROTOCOL_VERSION = "2026-07-28";

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
}

interface RpcResult<R> {
  status: number;
  result?: R;
  error?: { code: number; message: string };
}

/** One stateless MCP request as `who`. Returns the HTTP status and the JSON-RPC result or error. */
async function mcp<R>(who: Connection, method: string, params: Record<string, unknown>, name?: string): Promise<RpcResult<R>> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": PROTOCOL_VERSION,
    "Mcp-Method": method,
    Authorization: `Bearer ${who.token}`,
  };
  if (name) headers["Mcp-Name"] = name;
  const response = await exports.default.fetch(MCP_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
        },
      },
    }),
  });
  const text = await response.text();
  const json = (response.headers.get("content-type") ?? "").includes("text/event-stream")
    ? text.split("\n").find((l) => l.startsWith("data:"))?.slice("data:".length)
    : text;
  const body = JSON.parse(json || "{}") as { result?: R; error?: { code: number; message: string } };
  return { status: response.status, result: body.result, error: body.error };
}

const call = (who: Connection, tool: string, args: Record<string, unknown> = {}) =>
  mcp<ToolResult>(who, "tools/call", { name: tool, arguments: args }, tool);

async function createNoteAs(who: Connection, title: string): Promise<string> {
  const res = await call(who, "create_note", { title, body: `Private text of ${title}`, category: "general" });
  expect(res.result?.isError).not.toBe(true);
  return res.result?.structuredContent?.id as string;
}

async function listedIds(who: Connection): Promise<string[]> {
  const res = await call(who, "list_notes", { limit: 50 });
  const notes = (res.result?.structuredContent?.notes ?? []) as Array<{ id: string }>;
  return notes.map((n) => n.id);
}

async function listedResourceUris(who: Connection): Promise<string[]> {
  const res = await mcp<{ resources: Array<{ uri: string }> }>(who, "resources/list", {});
  return (res.result?.resources ?? []).map((r) => r.uri);
}

/** Asserts `who` cannot list, get, delete or read note `id` as a resource. */
async function expectCannotTouch(who: Connection, id: string): Promise<void> {
  expect(await listedIds(who)).not.toContain(id);
  expect(await listedResourceUris(who)).not.toContain(`note://${id}`);

  const get = await call(who, "get_note", { id });
  expect(get.result?.isError).toBe(true);
  expect(get.result?.content[0]?.text).toContain("No note with id");

  const del = await call(who, "delete_note", { id });
  expect(del.result?.isError).toBe(true);
  expect(del.result?.content[0]?.text).toContain("No note with id");

  const uri = `note://${id}`;
  const read = await mcp<unknown>(who, "resources/read", { uri }, uri); // Mcp-Name carries the URI
  expect(read.result).toBeUndefined();
  expect(read.error?.message ?? "").toMatch(/not found/i);
}

/** Signs up `name`, makes them a member of `orgId` and connects them to it (via the picker). */
async function memberOf(orgId: string, name: string, role: "member" | "admin" = "member") {
  const user = await signUpUser(name);
  const memberId = await addMember(orgId, user.userId, role);
  const connection = await connect(user.cookie, orgId);
  return { user, memberId, connection };
}

describe("same company: notes are per user", () => {
  it("5. user B cannot list, get, delete or read user A's note in the same company", async () => {
    const a = await signUpUser("Aisha");
    const company = await createCompany(a.userId, "Same Co");
    const aConn = await connect(a.cookie, company);
    const { connection: bConn } = await memberOf(company, "Bilal");
    expect(bConn.orgId).toBe(aConn.orgId);

    const id = await createNoteAs(aConn, "Aisha's pricing note");
    await expectCannotTouch(bConn, id);

    // B's failed delete did nothing: A still has the note.
    const stillThere = await call(aConn, "get_note", { id });
    expect(stillThere.result?.isError).not.toBe(true);
  });
});

describe("cross-company isolation", () => {
  it("5b. Ben (Lahore Supplies) cannot list, get, delete or read Rosa's note (Karachi Traders)", async () => {
    const rosa = await signUpUser("Rosa");
    const karachi = await createCompany(rosa.userId, "Karachi Traders");
    const rosaConn = await connect(rosa.cookie, karachi);

    const ben = await signUpUser("Ben");
    const lahore = await createCompany(ben.userId, "Lahore Supplies");
    const benConn = await connect(ben.cookie, lahore);

    expect(rosaConn.orgId).toBe(karachi);
    expect(benConn.orgId).toBe(lahore);

    const id = await createNoteAs(rosaConn, "Karachi Traders: price list");
    await expectCannotTouch(benConn, id);

    const stillThere = await call(rosaConn, "get_note", { id });
    expect(stillThere.result?.isError).not.toBe(true);
  });
});

describe("list_company_members (admin only)", () => {
  it("6. a member gets a 403-style error; an admin gets only their own company's people", async () => {
    const rosa = await signUpUser("Rosa Admin");
    const karachi = await createCompany(rosa.userId, "Karachi Traders");
    const rosaConn = await connect(rosa.cookie, karachi);
    const { user: sam, connection: samConn } = await memberOf(karachi, "Sam Member");

    const ben = await signUpUser("Ben Other");
    const lahore = await createCompany(ben.userId, "Lahore Supplies");
    await connect(ben.cookie, lahore);

    const asMember = await call(samConn, "list_company_members");
    expect(asMember.result?.isError).toBe(true);
    expect(asMember.result?.content[0]?.text).toContain("403 Forbidden");

    const asAdmin = await call(rosaConn, "list_company_members");
    expect(asAdmin.result?.isError).not.toBe(true);
    const members = asAdmin.result?.structuredContent?.members as Array<{ email: string; role: string }>;
    const emails = members.map((m) => m.email);
    expect(emails).toContain(rosa.email);
    expect(emails).toContain(sam.email);
    expect(emails).not.toContain(ben.email);
    expect(members.find((m) => m.email === rosa.email)?.role).toBe("admin");
    expect(members.find((m) => m.email === sam.email)?.role).toBe("member");
  });
});

describe("authority is re-checked on every request", () => {
  it("7. a user removed from the company gets 403 on the next /mcp call", async () => {
    const owner = await signUpUser("Owner");
    const company = await createCompany(owner.userId, "Removal Co");
    const { user: leaver, connection: leaverConn } = await memberOf(company, "Leaver");

    expect((await call(leaverConn, "list_notes")).status).toBe(200);

    // The real admin action, with the admin's own session.
    const removed = await exports.default.fetch(`${BASE}/api/auth/organization/remove-member`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie, origin: BASE },
      body: JSON.stringify({ memberIdOrEmail: leaver.email, organizationId: company }),
    });
    expect(removed.status).toBe(200);

    const afterRemoval = await call(leaverConn, "list_notes");
    expect(afterRemoval.status).toBe(403);
    expect(afterRemoval.result).toBeUndefined();
  });

  it("7b. an admin demoted to member loses list_company_members on the SAME token", async () => {
    const creator = await signUpUser("Creator");
    const company = await createCompany(creator.userId, "Demotion Co");
    const { memberId, connection: secondAdmin } = await memberOf(company, "Second Admin", "admin");

    const before = await call(secondAdmin, "list_company_members");
    expect(before.result?.isError).not.toBe(true);

    const demoted = await exports.default.fetch(`${BASE}/api/auth/organization/update-member-role`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: creator.cookie, origin: BASE },
      body: JSON.stringify({ memberId, role: "member", organizationId: company }),
    });
    expect(demoted.status).toBe(200);

    const after = await call(secondAdmin, "list_company_members"); // same token as before
    expect(after.result?.isError).toBe(true);
    expect(after.result?.content[0]?.text).toContain("403 Forbidden");
  });
});

describe("sign-up", () => {
  it("9. creates a personal company with the new user as admin", async () => {
    const user = await signUpUser("Newcomer");
    const { results } = await env.AUTH_DB
      .prepare("SELECT m.role, o.slug FROM member m JOIN organization o ON o.id = m.organizationId WHERE m.userId = ?")
      .bind(user.userId)
      .all<{ role: string; slug: string }>();
    expect(results).toEqual([{ role: "admin", slug: `personal-${user.userId}`.toLowerCase() }]);
  });
});

describe("tool schemas", () => {
  it("no tool takes a company or user id as input", async () => {
    const user = await signUpUser("Schema Checker");
    const conn = await connect(user.cookie);
    const res = await mcp<{ tools: Array<{ name: string; inputSchema: { properties?: Record<string, unknown> } }> }>(
      conn,
      "tools/list",
      {},
    );
    const forbidden = ["orgId", "org_id", "userId", "user_id", "organizationId", "companyId"];
    const tools = res.result?.tools ?? [];
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      const names = Object.keys(tool.inputSchema.properties ?? {});
      expect(names.filter((n) => forbidden.includes(n)), `tool ${tool.name}`).toEqual([]);
    }
  });
});

describe("CIMD fetcher (src/cimd-fetch.ts)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const DOC = "https://client.example/oauth/client.json";

  for (const status of [301, 302, 303, 307, 308]) {
    it(`8. refuses a ${status} redirect`, async () => {
      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response(null, { status, headers: { location: "https://evil.example/client.json" } }),
      );
      await expect(workersCimdFetch(DOC)).rejects.toThrow(/redirect/i);
    });
  }

  it("8. passes 304 Not Modified through, and never follows redirects itself", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 304 }));
    const response = await workersCimdFetch(DOC, { headers: { "if-none-match": '"v1"' } });
    expect(response.status).toBe(304);
    const init = spy.mock.calls[0]?.[1];
    expect(init?.redirect).toBe("manual");
    expect(new Headers(init?.headers).get("if-none-match")).toBe('"v1"');
  });

  it("8. refuses an http: URL without fetching it", async () => {
    const spy = vi.spyOn(globalThis, "fetch");
    await expect(workersCimdFetch("http://client.example/oauth/client.json")).rejects.toThrow(/https/);
    expect(spy).not.toHaveBeenCalled();
  });
});
