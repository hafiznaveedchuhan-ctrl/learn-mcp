/**
 * Step 15: events never cross companies (README submission checklist:
 * "Tenant isolation: events and subscriptions never cross companies").
 * Every test runs in BOTH directions (Karachi, shared tier <-> Lahore, enterprise tier).
 *
 *   TE-1 a's new order: b's events/poll, b's list_recent_events and b's
 *        webhook subscriber never see it; a's own subscriber gets it
 *   TE-2 a forged queue message (a's event id under b's company) finds nothing
 *        in b's outbox and delivers nothing
 *   TE-3 b's subscription directory never lists a's subscribers, and a's
 *        cursor read under b's token shows only b's events
 *   TE-4 authority at delivery time: a subscriber REMOVED from the company gets
 *        nothing, and their subscription is dropped
 */
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import type { EventOccurrence } from "../../src/events";
import { handleEventMessage, type Deliver } from "../../src/event-consumer";
import { callTool, mcpRequest } from "../mcp-client";
import { callConfirmed } from "../confirm-helpers";
import { withOwnerTenant } from "../owner-db";
import { SECRET, TEST_HOOK, objectOf, order, outbox, poll, refused, textOf, waitFor } from "../event-helpers";
import { DIRECTIONS, mentions, pair, setupTwoCompanies, type Company, type Person, type TwoCompanies } from "./companies";

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("EventWall");
}, 120_000);

async function subscribe(p: Person, path: string): Promise<string> {
  const res = await mcpRequest<{ id: string }>(
    p.conn.token,
    "events/subscribe",
    { name: "order.created", arguments: {}, delivery: { mode: "webhook", url: `${TEST_HOOK}/${path}`, secret: SECRET }, cursor: null },
    "order.created",
  );
  expect(res.error, JSON.stringify(res.error)).toBeUndefined();
  return res.result!.id;
}

function directory(co: Company): Promise<Array<{ subscription_id: string; user_id: string }>> {
  return withOwnerTenant(
    co.orgId,
    async (db) =>
      (await db.query<{ subscription_id: string; user_id: string }>("SELECT subscription_id, user_id FROM public.event_subscribers WHERE org_id = $1", [co.orgId])).rows,
    co.binding,
  );
}

async function published(co: Company, eventId: string): Promise<true> {
  return waitFor(async () => ((await outbox(co)).find((r) => r.event_id === eventId)?.published ? true : undefined), "published_at");
}

describe.each(DIRECTIONS)("events: %s", (direction) => {
  it("TE-1. a's order never reaches b (poll, fallback tool, webhook); a's own subscriber gets it", async () => {
    const { a, b } = pair(c, direction);
    const tag = direction.startsWith("Karachi") ? "k1" : "l1";
    await subscribe(a.member, `${tag}-a`);
    await subscribe(b.member, `${tag}-b`);
    const bStart = await poll(b.member.conn.token, null);

    const created = await order(a, a.admin.conn.token);
    const event = (await outbox(a)).find((r) => r.dedupe_key === created.order_number)!;
    await waitFor(async () => ((await objectOf(a, a.member.user.userId).testInbox()).some((d) => d.body.includes(event.event_id)) ? true : undefined), "a's delivery");
    await published(a, event.event_id);

    // b: not in its outbox, its poll, its fallback tool or its webhook inbox.
    expect((await outbox(b)).some((r) => r.event_id === event.event_id)).toBe(false);
    const bPoll = await poll(b.member.conn.token, bStart.result!.cursor);
    expect(bPoll.result!.events.some((e) => e.eventId === event.event_id)).toBe(false);
    const recent = await callTool(b.member.conn.token, "list_recent_events", { limit: 20 });
    expect(refused(recent), textOf(recent)).toBe(false);
    const bEvents = (recent.result!.structuredContent as { events: EventOccurrence[] }).events;
    expect(bEvents.some((e) => e.eventId === event.event_id)).toBe(false);
    expect(mentions(JSON.stringify(recent.result), a)).toBe(false);
    const bInbox = await objectOf(b, b.member.user.userId).testInbox();
    expect(bInbox.some((d) => d.body.includes(event.event_id) || mentions(d.body, a))).toBe(false);
  });

  it("TE-2. a forged queue message (a's event under b's company) delivers nothing", async () => {
    const { a, b } = pair(c, direction);
    const created = await order(a, a.admin.conn.token);
    const event = (await outbox(a)).find((r) => r.dedupe_key === created.order_number)!;
    const calls: string[] = [];
    const recorder: Deliver = async (_ctx, subscriptionId) => {
      calls.push(subscriptionId);
      return "delivered";
    };
    const outcome = await handleEventMessage(
      { eventId: event.event_id, orgId: b.orgId, userId: b.admin.user.userId, requestId: crypto.randomUUID() },
      env.AUTH_DB,
      false,
      recorder,
    );
    expect(outcome).toBe("ack");
    expect(calls).toEqual([]);
    expect((await outbox(b)).some((r) => r.event_id === event.event_id)).toBe(false);
  });

  it("TE-3. b's directory never lists a's subscribers; b's cursor read shows only b's events", async () => {
    const { a, b } = pair(c, direction);
    const aUsers = [a.admin.user.userId, a.member.user.userId];
    expect((await directory(b)).some((r) => aUsers.includes(r.user_id))).toBe(false);

    // A cursor is only a position: even "from the very start" (seq 0), or a
    // cursor a's own poll gave out, reads only b's rows (RLS and org_id = $1).
    const aCursor = (await poll(a.member.conn.token, null)).result!.cursor;
    const withACursor = await poll(b.member.conn.token, aCursor);
    expect(withACursor.error).toBeUndefined();
    const everything = await poll(b.member.conn.token, `c${btoa("seq:0")}`, { maxEvents: 100 });
    const bIds = new Set((await outbox(b)).map((r) => r.event_id));
    expect(everything.result!.events.every((e) => bIds.has(e.eventId))).toBe(true);
    expect(withACursor.result!.events.every((e) => bIds.has(e.eventId))).toBe(true);
    expect(mentions(JSON.stringify(everything.result), a)).toBe(false);
  });
});

describe("events: authority at delivery time", () => {
  it("TE-4. a subscriber removed from the company gets nothing, and their subscription is dropped", async () => {
    const l = c.lahore;
    // A fresh member who subscribes, then is removed by the admin.
    const { addMember, connect, signUpUser } = await import("../oauth");
    const user = await signUpUser("Leaver EventWall");
    await addMember(l.orgId, user.userId, "member");
    const leaver = { user, conn: await connect(user.cookie, l.orgId) };
    const id = await subscribe(leaver, "leaver");
    expect((await directory(l)).some((r) => r.subscription_id === id)).toBe(true);

    const removed = await callConfirmed(l.admin.conn.token, "remove_member", { email: user.email });
    expect(refused(removed), textOf(removed)).toBe(false);

    const created = await order(l, l.admin.conn.token);
    const event = (await outbox(l)).find((r) => r.dedupe_key === created.order_number)!;
    await published(l, event.event_id);
    expect((await objectOf(l, user.userId).testInbox()).some((d) => d.body.includes(event.event_id))).toBe(false);
    expect((await directory(l)).some((r) => r.user_id === user.userId)).toBe(false);
  });
});
