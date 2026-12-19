/**
 * Step 16 (README prompt 8, SECURITY.md R12): the audit trail.
 *
 *   AU-1 a write leaves exactly one audit row with the verified company, user,
 *        tool, outcome and request id, and no email, name or argument
 *   AU-2 a confirmation request, a refusal and the confirmed write each get
 *        their own row (ok / confirmation_requested / refused)
 *   AU-3 the connector can INSERT and SELECT audit rows, never UPDATE or
 *        DELETE them, and sees only its own company's rows
 *   AU-4 the one log line per tool call carries ids and the outcome only
 *   AU-5 read tools write no audit row
 */
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { callTool } from "./mcp-client";
import { confirmationOf } from "./confirm-helpers";
import { CONNECTOR_ROLE, setTenant, withOwnerDb, withOwnerTenant } from "./owner-db";
import { setupTwoCompanies, type TwoCompanies } from "./tenancy/companies";

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("Audit");
}, 120_000);

afterEach(() => {
  vi.restoreAllMocks();
});

interface AuditRow {
  org_id: string;
  user_id: string;
  tool: string;
  outcome: string;
  request_id: string;
}

/** Karachi's audit rows (shared database), oldest first, read as the owner. */
async function karachiRows(): Promise<AuditRow[]> {
  return withOwnerTenant(c.karachi.orgId, async (db) =>
    (await db.query<AuditRow>("SELECT org_id, user_id, tool, outcome, request_id FROM public.audit_log WHERE org_id = $1 AND user_id <> 'fixture' ORDER BY id", [c.karachi.orgId])).rows,
  );
}

describe("audit log", () => {
  it("AU-1 and AU-2. each write call leaves one row with ids and the outcome only", async () => {
    const rosa = c.karachi.admin;
    const before = (await karachiRows()).length;

    // ok: a write that succeeds.
    const added = await callTool(rosa.conn.token, "add_to_draft", { product: c.karachi.productName, quantity: 1, customer_email: c.karachi.customerEmail });
    expect(added.result?.isError).toBeFalsy();
    // confirmation_requested: clear_draft's first call writes nothing.
    const asked = await callTool(rosa.conn.token, "clear_draft", {});
    const needed = confirmationOf(asked)!;
    expect(needed).toBeDefined();
    // refused: the wrong word.
    await callTool(rosa.conn.token, "clear_draft", { confirmation_token: needed.confirmation_token, confirm_text: "nope" });
    // ok: the confirmed clear.
    await callTool(rosa.conn.token, "clear_draft", { confirmation_token: needed.confirmation_token, confirm_text: "CLEAR" });

    const rows = (await karachiRows()).slice(before);
    expect(rows.map((r) => [r.tool, r.outcome])).toEqual([
      ["add_to_draft", "ok"],
      ["clear_draft", "confirmation_requested"],
      ["clear_draft", "refused"],
      ["clear_draft", "ok"],
    ]);
    for (const row of rows) {
      expect(row.org_id).toBe(c.karachi.orgId); // from the verified token
      expect(row.user_id).toBe(rosa.user.userId);
      expect(row.request_id.length).toBeGreaterThan(0);
      // Never personal data or arguments.
      expect(JSON.stringify(row)).not.toContain("@");
      expect(JSON.stringify(row)).not.toContain(c.karachi.productName);
    }
    // One request id per call.
    expect(new Set(rows.map((r) => r.request_id)).size).toBe(rows.length);
  }, 120_000);

  it("AU-3. the connector may add and read audit rows, never change or delete them, and sees only its company", async () => {
    await withOwnerDb(async (client) => {
      await client.query("BEGIN");
      try {
        // SET ROLE needs the SET option on the membership (PostgreSQL 16+); the
        // owner may grant it to itself, and the ROLLBACK takes it away again
        // (the same as test/data-matrix.test.ts).
        const { rows } = await client.query<{ can_set: boolean }>("SELECT pg_has_role(current_user, $1, 'SET') AS can_set", [CONNECTOR_ROLE]);
        if (!rows[0]!.can_set) await client.query(`GRANT ${CONNECTOR_ROLE} TO current_user WITH SET TRUE`);
        await client.query(`SET LOCAL ROLE ${CONNECTOR_ROLE}`);
        await setTenant(client, c.karachi.orgId);
        await client.query("INSERT INTO public.audit_log (org_id, user_id, tool, outcome, request_id) VALUES ($1, 'au3', 'create_order', 'ok', 'au3')", [c.karachi.orgId]);
        const seen = await client.query<{ org_id: string }>("SELECT DISTINCT org_id FROM public.audit_log");
        expect(seen.rows.map((r) => r.org_id)).toEqual([c.karachi.orgId]);
        for (const sql of ["UPDATE public.audit_log SET outcome = 'ok' WHERE user_id = 'au3'", "DELETE FROM public.audit_log WHERE user_id = 'au3'"]) {
          await client.query("SAVEPOINT s");
          const error = await client.query(sql).then(
            () => undefined,
            (e: { code?: string }) => e,
          );
          expect(error?.code, sql).toBe("42501"); // permission denied
          await client.query("ROLLBACK TO SAVEPOINT s");
        }
        // Writing a row for another company is refused by row-level security.
        await client.query("SAVEPOINT s");
        const crossWrite = await client
          .query("INSERT INTO public.audit_log (org_id, user_id, tool, outcome, request_id) VALUES ($1, 'au3', 'create_order', 'ok', 'au3')", [c.lahore.orgId])
          .then(
            () => undefined,
            (e: { code?: string }) => e,
          );
        expect(crossWrite?.code).toBe("42501");
        await client.query("ROLLBACK TO SAVEPOINT s");
      } finally {
        await client.query("ROLLBACK");
      }
    });
  });

  it("AU-4. the log line per tool call has ids, the tool and the outcome, never an email or token", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
    const sam = c.karachi.member;
    await callTool(sam.conn.token, "list_orders", {});
    await callTool(sam.conn.token, "create_order", { customer_email: c.karachi.customerEmail, lines: [{ product: c.karachi.productName, quantity: 1 }] });

    const calls = lines.filter((l) => l.includes('"audit":"tool_call"')).map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(calls.map((x) => [x.tool, x.outcome])).toEqual([
      ["list_orders", "ok"],
      ["create_order", "ok"],
    ]);
    for (const x of calls) {
      // Step 17 added error_type and trace_id (null when there is none).
      expect(Object.keys(x).sort()).toEqual(["audit", "era", "error_type", "ms", "org", "outcome", "request_id", "tool", "trace_id", "user"]);
      expect(x.error_type).toBeNull();
      expect(x).toMatchObject({ org: c.karachi.orgId, user: sam.user.userId, era: "modern" });
    }
    const all = lines.join("\n");
    expect(all).not.toContain(c.karachi.customerEmail);
    expect(all).not.toContain(sam.conn.token);
    expect(all).not.toContain(env.REQUEST_STATE_KEY);
  }, 60_000);

  it("AU-5. read tools write no audit row", async () => {
    const before = (await karachiRows()).length;
    for (const tool of ["list_orders", "get_company_settings", "view_draft", "list_my_companies"]) {
      await callTool(c.karachi.member.conn.token, tool, {});
    }
    expect((await karachiRows()).length).toBe(before);
  });
});
