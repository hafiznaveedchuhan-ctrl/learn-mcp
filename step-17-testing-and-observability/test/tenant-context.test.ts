/**
 * Step 07 Phase C (README prompt 3): the tenant module (src/tenant.ts).
 *
 * - The tenant context { orgId, userId, role, tier, requestId } is resolved once
 *   per request from the VERIFIED token, with membership, role and tier read
 *   from D1 on every request.
 * - The tenant-scoped helpers every later step uses: tenantKey, tenantObjectName,
 *   TenantEnvelope, tenantLog.
 * - Negative tests: no tenant row, a removed member, an argument that names
 *   another company. (A demoted admin is test 7b in test/tenancy.test.ts.)
 *
 * Where each part runs: the first describe block is pure logic; the rest use
 * the local test D1 (Miniflare), and the last one also the Neon test database.
 */
import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CallContext } from "../src/identity";
import { databaseError } from "../src/server";
import {
  newEnvelope,
  newRequestId,
  resolveTenant,
  tenantKey,
  tenantLog,
  tenantObjectName,
  type TenantContext,
} from "../src/tenant";
import { callTool } from "./mcp-client";
import { BASE, addMember, connect, connectNewUser, createCompany, signUpUser } from "./oauth";
import { insertKnownCompany } from "./sales-fixtures";

/** A tool-call context, the shape requireIdentity() reads (the test plays the token check). */
function ctxFor(tenant: Partial<TenantContext> & Pick<TenantContext, "orgId">): CallContext {
  const identity: TenantContext = {
    userId: "user-1",
    role: "member",
    tier: "shared",
    database: "HYPERDRIVE",
    requestId: "req-1",
    ...tenant,
  };
  return { http: { authInfo: { token: "test", clientId: "test", scopes: [], extra: { identity } } } };
}

const A = ctxFor({ orgId: "org-a", userId: "user-a", requestId: "req-a" });
const B = ctxFor({ orgId: "org-b", userId: "user-b", requestId: "req-b" });

describe("tenant-scoped helpers (pure logic)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("tenantKey starts with the company, and two companies never share a key", () => {
    expect(tenantKey(A, "settings")).toBe("org:org-a:settings");
    expect(tenantKey(A, "cache", "v1")).toBe("org:org-a:cache:v1");
    expect(tenantKey(B, "settings")).toBe("org:org-b:settings");
    expect(tenantKey(A, "settings")).not.toBe(tenantKey(B, "settings"));
  });

  it("tenantKey refuses no parts, an empty part, and a part with ':' (no faked prefix)", () => {
    expect(() => tenantKey(A)).toThrow(/at least one part/);
    expect(() => tenantKey(A, "")).toThrow(/non-empty/);
    // Without this rule, A could build "org:org-a:x:org:org-b:settings"-style keys.
    expect(() => tenantKey(A, "org:org-b:settings")).toThrow(/':'/);
  });

  it("tenantObjectName is org:<orgId>:user:<userId>, from the verified context only", () => {
    expect(tenantObjectName(A)).toBe("org:org-a:user:user-a");
    expect(tenantObjectName(B)).toBe("org:org-b:user:user-b");
  });

  it("newEnvelope carries exactly { orgId, userId, requestId } from the context, and is frozen", () => {
    const envelope = newEnvelope(A);
    expect(envelope).toEqual({ orgId: "org-a", userId: "user-a", requestId: "req-a" });
    expect(Object.keys(envelope).sort()).toEqual(["orgId", "requestId", "userId"]);
    expect(Object.isFrozen(envelope)).toBe(true);
  });

  it("newRequestId gives a fresh UUID every time", () => {
    const ids = new Set(Array.from({ length: 20 }, () => newRequestId()));
    expect(ids.size).toBe(20);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("tenantLog starts every line with the company", () => {
    const logged: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(" ")));
    tenantLog(A, "something happened");
    expect(logged).toEqual(["org:org-a something happened"]);
  });

  it("databaseError with ctx logs the company and the SQLSTATE, still never the message", () => {
    const marker = `LEAKMARK-${crypto.randomUUID()}`;
    const logged: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(" ")));
    const error = Object.assign(new Error(`invalid input syntax for type integer: "${marker}"`), { code: "22P02" });

    const result = databaseError("list_orders", error, A);

    expect(logged).toEqual(["org:org-a list_orders failed: SQLSTATE 22P02"]);
    expect(JSON.stringify(result)).not.toContain(marker);
  });

  it("resolveTenant refuses a token with no company before reading D1", async () => {
    const result = await resolveTenant(env.AUTH_DB, { sub: "someone" }, "req");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(403);
      expect(await result.response.text()).toContain("not bound to a company");
    }
  });
});

describe("every company gets a tenant row (D1, organizationHooks in src/auth.ts)", () => {
  it("a personal company and a created company both start on the shared tier", async () => {
    const user = await signUpUser("Tenant Row");
    const company = await createCompany(user.userId, "Tenant Row Co");
    const { results } = await env.AUTH_DB
      .prepare(
        `SELECT m.organizationId AS orgId, t.tier AS tier, t.databaseBinding AS binding
           FROM member m LEFT JOIN tenant t ON t.organizationId = m.organizationId
          WHERE m.userId = ? ORDER BY m.createdAt`,
      )
      .bind(user.userId)
      .all<{ orgId: string; tier: string | null; binding: string | null }>();

    expect(results).toHaveLength(2);
    expect(results.map((r) => r.orgId)).toContain(company);
    for (const row of results) {
      expect(row.tier).toBe("shared");
      expect(row.binding).toBe("HYPERDRIVE");
    }
  });
});

describe("negative: the request is refused before any tool runs", () => {
  it("a company with no tenant row gets 403 on the next call (fails closed, never treated as shared)", async () => {
    const conn = await connectNewUser("No Tenant Row");
    expect((await callTool(conn.token, "list_company_members")).status).toBe(200); // control

    await env.AUTH_DB.prepare("DELETE FROM tenant WHERE organizationId = ?").bind(conn.orgId).run();

    for (const tool of ["list_company_members", "list_orders"]) {
      const res = await callTool(conn.token, tool);
      expect(res.status, tool).toBe(403);
      expect(res.result, tool).toBeUndefined();
      expect(res.error?.message, tool).toContain("not set up on this server");
    }
  });

  it("a removed member gets 403 on a business (Neon) tool with the same token", async () => {
    const owner = await signUpUser("Removal Owner");
    const company = await createCompany(owner.userId, "Removal Neon Co");
    const leaver = await signUpUser("Removed Member");
    await addMember(company, leaver.userId, "member");
    const leaverConn = await connect(leaver.cookie, company);

    const before = await callTool(leaverConn.token, "list_orders");
    expect(before.status).toBe(200);
    expect(before.result?.isError).not.toBe(true);

    // The real admin action, with the admin's own session.
    const removed = await exports.default.fetch(`${BASE}/api/auth/organization/remove-member`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie, origin: BASE },
      body: JSON.stringify({ memberIdOrEmail: leaver.email, organizationId: company }),
    });
    expect(removed.status).toBe(200);

    const after = await callTool(leaverConn.token, "list_orders"); // same, still unexpired token
    expect(after.status).toBe(403);
    expect(after.result).toBeUndefined();
  });
});

describe("negative: a tool argument that names another company changes nothing", () => {
  // Each call adds a field naming B's company. Zod strips unknown fields (or a
  // strict schema refuses them); either way the company still comes only from
  // A's token, so B's rows never appear.
  it("as company A, org_id / orgId / company = B's id still returns only A's data", async () => {
    const a = await connectNewUser("Arg Owner A");
    const b = await connectNewUser("Arg Owner B");
    await insertKnownCompany(a.orgId, "ArgAOnly");
    await insertKnownCompany(b.orgId, "ArgBOnly");

    const attempts: Array<[string, Record<string, unknown>]> = [
      ["list_orders", { org_id: b.orgId }],
      ["get_sales_summary", { by: "customer", orgId: b.orgId }],
      ["answer_business_question", { question: "best_customers", company: b.orgId }],
    ];
    for (const [tool, args] of attempts) {
      const res = await callTool(a.token, tool, args);
      const text = JSON.stringify(res);
      expect(text, tool).not.toContain("ArgBOnly");
      if (res.result && !res.result.isError) expect(text, tool).toContain("ArgAOnly");
    }
  });
});
