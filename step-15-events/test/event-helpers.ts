/**
 * Step 15: helpers shared by the events tests (test/events.test.ts and
 * test/tenancy/events.test.ts). No tests here.
 */
import { expect } from "vitest";
import type { EventOccurrence } from "../src/events";
import type { CallContext, TenantContext } from "../src/identity";
import { userStateFor } from "../src/user-state-client";
import { callTool, mcpRequest, type RpcResult, type ToolResult } from "./mcp-client";
import { withOwnerTenant } from "./owner-db";
import type { Company } from "./tenancy/companies";


export const SECRET = `whsec_${btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => 200 - i)))}`;
/** The test-only webhook host (vitest.config.ts TEST_WEBHOOK_HOSTS): deliveries land in the object's inbox. */
export const TEST_HOOK = "https://hooks.stockroom-test.com";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const textOf = (res: RpcResult<ToolResult>) => res.result?.content[0]?.text ?? res.error?.message ?? "";
export const refused = (res: RpcResult<ToolResult>) => res.error !== undefined || res.result?.isError === true;

export interface OutboxRow {
  event_id: string;
  name: string;
  dedupe_key: string;
  data: Record<string, unknown>;
  published: boolean;
}

/** As the owner acting for the company, in its own database: its outbox rows, oldest first. */
export function outbox(co: Company): Promise<OutboxRow[]> {
  return withOwnerTenant(
    co.orgId,
    async (db) =>
      (
        await db.query<OutboxRow>(
          `SELECT event_id::text AS event_id, name, dedupe_key, data, published_at IS NOT NULL AS published
             FROM public.event_outbox WHERE org_id = $1 ORDER BY seq`,
          [co.orgId],
        )
      ).rows,
    co.binding,
  );
}

/** The person's own UserState object (the same name the server builds from the verified token). */
export function objectOf(co: Company, userId: string) {
  const identity: TenantContext = { orgId: co.orgId, userId, role: "member", tier: co.tier, database: co.binding, requestId: "test" };
  const ctx: CallContext = { http: { authInfo: { token: "test", clientId: "test", scopes: [], extra: { identity } } } };
  return userStateFor(ctx);
}

/** Waits (up to ~20 s) until `check` returns a value that isn't undefined. */
export async function waitFor<T>(check: () => Promise<T | undefined>, what: string): Promise<T> {
  for (let i = 0; i < 40; i++) {
    const value = await check();
    if (value !== undefined) return value;
    await sleep(500);
  }
  throw new Error(`timed out waiting for ${what}`);
}

export async function order(co: Company, token: string, quantity = 1): Promise<{ order_number: string; total: number }> {
  const res = await callTool(token, "create_order", { customer_email: co.customerEmail, lines: [{ product: co.productName, quantity }] });
  expect(refused(res), textOf(res)).toBe(false);
  return res.result!.structuredContent as { order_number: string; total: number };
}

type PollResult = { events: EventOccurrence[]; cursor: string; truncated: boolean; hasMore: boolean; nextPollMs: number };
export const poll = (token: string, cursor: string | null, extra: Record<string, unknown> = {}) =>
  mcpRequest<PollResult>(token, "events/poll", { name: "order.created", arguments: {}, cursor, ...extra }, "order.created");

