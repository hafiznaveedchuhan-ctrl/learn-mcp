/**
 * Step 15: the Events extension end to end, through /mcp with real tokens, the
 * real outbox (0017) and the real events queue (README prompts 2 to 6).
 *
 *   EV-1  server/discover advertises the Events extension next to Tasks, and
 *         events/list describes the two events: poll + webhook, schemas with
 *         no personal fields
 *   EV-2  create_order writes exactly ONE order.created row in its transaction,
 *         with a small payload (no email, no lines); events/poll from null gives
 *         a cursor, then that event, then nothing new
 *   EV-3  a rolled-back order (unknown product) writes NO event
 *   EV-4  sales.threshold_reached: off at threshold 0; once set, the order that
 *         reaches it fires it ONCE for the month, and later orders don't
 *   EV-5  submit_draft fires order.created once; bulk imports fire none
 *   EV-6  protocol errors: push is Unsupported (-32026), an unknown event is
 *         NotFound (-32023), arguments and a foreign cursor are InvalidParams
 *   EV-7  events/subscribe refuses http, private addresses and bad secrets;
 *         subscribing again refreshes the SAME id; unsubscribe removes it
 *   EV-8  a webhook subscriber receives the event through the queue, signed, and
 *         the outbox row is marked published
 *   EV-9  list_recent_events: newest first, small pages with next_cursor,
 *         read-only annotations, a foreign cursor refused
 */
import { beforeAll, describe, expect, it } from "vitest";
import { EVENTS_ERRORS } from "../src/events-ext";
import type { EventOccurrence } from "../src/events";
import { IMPORT_HEADER } from "../src/imports";
import { webhookSecretKey } from "../src/webhook";
import { callTool, mcpRequest } from "./mcp-client";
import { PAST_DATE } from "./import-helpers";
import { withOwnerTenant } from "./owner-db";
import { setupTwoCompanies, type TwoCompanies } from "./tenancy/companies";
import { SECRET, TEST_HOOK, objectOf, order, outbox, poll, refused, textOf, waitFor } from "./event-helpers";

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("Eventful");
  // The sales fixtures save a settings row with a threshold (step 07, for the
  // data matrix). These tests start with the threshold OFF (0), set through the
  // real tool, so an order fires only order.created until EV-4 sets a line.
  for (const co of [c.karachi, c.lahore]) {
    const off = await callTool(co.admin.conn.token, "update_company_settings", { sales_threshold: 0 });
    expect(refused(off), textOf(off)).toBe(false);
  }
}, 120_000);

describe("Events extension", () => {
  it("EV-1. discover advertises Events (and Tasks); events/list describes both events", async () => {
    const k = c.karachi;
    const discover = await mcpRequest<{ capabilities: { extensions?: Record<string, unknown> } }>(k.member.conn.token, "server/discover", {});
    expect(discover.error).toBeUndefined();
    expect(discover.result?.capabilities.extensions).toMatchObject({
      "io.modelcontextprotocol/events": {},
      "io.modelcontextprotocol/tasks": {},
    });

    const list = await mcpRequest<{ events: Array<{ name: string; delivery: string[]; payloadSchema: { properties: Record<string, unknown> } }> }>(
      k.member.conn.token,
      "events/list",
      {},
    );
    expect(list.error).toBeUndefined();
    expect(list.result!.events.map((e) => e.name)).toEqual(["order.created", "sales.threshold_reached"]);
    for (const e of list.result!.events) {
      expect(e.delivery).toEqual(["poll", "webhook"]);
      const fields = Object.keys(e.payloadSchema.properties);
      expect(fields.some((f) => /email|address|phone|lines/i.test(f)), fields.join(",")).toBe(false);
    }
  });

  it("EV-2. one order -> one order.created in its transaction; poll: null -> cursor -> the event -> nothing new", async () => {
    const k = c.karachi;
    const start = await poll(k.member.conn.token, null);
    expect(start.error).toBeUndefined();
    expect(start.result).toMatchObject({ events: [], truncated: false, hasMore: false });
    const before = (await outbox(k)).length;

    const created = await order(k, k.admin.conn.token);
    const rows = (await outbox(k)).filter((r) => r.name === "order.created");
    expect((await outbox(k)).length).toBe(before + 1); // threshold is 0 (off): only the order event
    const mine = rows.find((r) => r.dedupe_key === created.order_number)!;
    expect(Object.keys(mine.data).sort()).toEqual(["currency", "customer", "order_date", "order_number", "total"]);
    expect(mine.data.total).toBe(created.total);
    expect(String(mine.data.customer)).toMatch(/^«.*»$/); // user-typed text, marked as data
    expect(JSON.stringify(mine.data)).not.toContain(k.customerEmail);

    const next = await poll(k.member.conn.token, start.result!.cursor);
    expect(next.result!.events.map((e) => e.eventId)).toEqual([mine.event_id]);
    expect(next.result!.events[0]).toMatchObject({ name: "order.created", data: { order_number: created.order_number } });
    expect(next.result!.cursor).not.toBe(start.result!.cursor);

    const again = await poll(k.member.conn.token, next.result!.cursor);
    expect(again.result!.events).toEqual([]);
    expect(again.result!.cursor).toBe(next.result!.cursor);
  });

  it("EV-3. a rolled-back order writes no event", async () => {
    const k = c.karachi;
    const before = await outbox(k);
    const res = await callTool(k.admin.conn.token, "create_order", {
      customer_email: k.customerEmail,
      lines: [{ product: k.productName, quantity: 1 }, { product: "No Such Product", quantity: 1 }],
    });
    expect(res.result?.isError).toBe(true);
    // Compare WHICH events exist, not their published flag: the real queue
    // consumer may publish an earlier event while this test runs.
    const ids = (rows: Awaited<ReturnType<typeof outbox>>) => rows.map((r) => r.event_id).sort();
    expect(ids(await outbox(k))).toEqual(ids(before));
  });

  it("EV-4. the threshold: off at 0; once set, it fires ONCE for the month", async () => {
    const l = c.lahore;
    const thresholdEvents = async () => (await outbox(l)).filter((r) => r.name === "sales.threshold_reached");
    await order(l, l.admin.conn.token);
    expect(await thresholdEvents()).toEqual([]); // threshold 0 = off

    // The month's sales right now, read as the owner; the line goes just above them.
    const month = new Date().toISOString().slice(0, 7);
    const monthTotal = await withOwnerTenant(
      l.orgId,
      async (db) =>
        Number(
          (
            await db.query<{ t: number }>(
              `SELECT coalesce(sum(i.quantity * i.unit_price), 0)::float8 AS t FROM public.orders o
                 JOIN public.order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
                WHERE o.org_id = $1 AND to_char(o.order_date, 'YYYY-MM') = $2`,
              [l.orgId, month],
            )
          ).rows[0]!.t,
        ),
      l.binding,
    );
    const threshold = monthTotal + 1;
    const set = await callTool(l.admin.conn.token, "update_company_settings", { sales_threshold: threshold });
    expect(refused(set), textOf(set)).toBe(false);

    const crossing = await order(l, l.admin.conn.token);
    await order(l, l.admin.conn.token); // a later order in the same month
    const fired = await thresholdEvents();
    expect(fired).toHaveLength(1);
    expect(fired[0]!.dedupe_key).toBe(month);
    expect(fired[0]!.data).toMatchObject({ month, threshold });
    expect(Number(fired[0]!.data.total)).toBeCloseTo(monthTotal + crossing.total, 2);
  });

  it("EV-5. submit_draft fires order.created once; a bulk import fires none", async () => {
    const k = c.karachi;
    const before = (await outbox(k)).length;
    const add = await callTool(k.member.conn.token, "add_to_draft", { product: k.productName, quantity: 2, customer_email: k.customerEmail });
    expect(refused(add), textOf(add)).toBe(false);
    const submit = await callTool(k.member.conn.token, "submit_draft", {});
    expect(refused(submit), textOf(submit)).toBe(false);
    const after = await outbox(k);
    expect(after.length).toBe(before + 1);
    expect(after[after.length - 1]!.dedupe_key).toBe((submit.result!.structuredContent as { order_number: string }).order_number);

    const csv = [IMPORT_HEADER, `${k.customerEmail},${PAST_DATE},${k.productName},1`].join("\n");
    const imported = await callTool(k.admin.conn.token, "bulk_import_orders", { csv });
    expect(refused(imported), textOf(imported)).toBe(false);
    const importId = (imported.result!.structuredContent as { import_id: string }).import_id;
    await waitFor(async () => {
      const s = await callTool(k.admin.conn.token, "get_import_status", { import_id: importId });
      return (s.result?.structuredContent as { status?: string } | undefined)?.status === "finished" ? true : undefined;
    }, "the import to finish");
    expect((await outbox(k)).length).toBe(before + 1);
  });

  it("EV-6. protocol errors: push Unsupported, unknown event NotFound, arguments and foreign cursors InvalidParams", async () => {
    const token = c.karachi.member.conn.token;
    const stream = await mcpRequest(token, "events/stream", { name: "order.created", arguments: {}, cursor: null }, "order.created");
    expect(stream.error?.code).toBe(EVENTS_ERRORS.Unsupported);
    expect(stream.error?.message).toMatch(/events\/poll|list_recent_events/);

    const unknown = await mcpRequest(token, "events/poll", { name: "orders.deleted", arguments: {}, cursor: null }, "orders.deleted");
    expect(unknown.error).toMatchObject({ code: EVENTS_ERRORS.NotFound, data: { kind: "event" } });

    const withCompany = await poll(token, null, { arguments: { orgId: c.lahore.orgId } });
    expect(withCompany.error?.code).toBe(-32602);
    const forged = await poll(token, "not-a-cursor");
    expect(forged.error?.code).toBe(-32602);
  });

  it("EV-7. subscribe refuses unsafe URLs and bad secrets; again = same id (a refresh); unsubscribe removes it", async () => {
    const k = c.karachi;
    const token = k.member.conn.token;
    const sub = (url: string, secret = SECRET, ttlMs?: number) =>
      mcpRequest<{ id: string; refreshBefore: string; cursor: string; truncated: boolean }>(
        token,
        "events/subscribe",
        { name: "order.created", arguments: {}, delivery: { mode: "webhook", url, secret }, cursor: null, ...(ttlMs ? { ttlMs } : {}) },
        "order.created",
      );

    for (const bad of ["http://hooks.stockroom-test.com/x", "https://127.0.0.1/x", "https://169.254.169.254/x", "https://localhost/x"]) {
      expect((await sub(bad)).error?.code, bad).toBe(-32602);
    }
    expect((await sub(`${TEST_HOOK}/k7`, "whsec_short")).error?.code).toBe(-32602);
    expect(webhookSecretKey(SECRET)).toBeDefined();

    const first = await sub(`${TEST_HOOK}/k7`);
    expect(first.error, JSON.stringify(first.error)).toBeUndefined();
    expect(first.result!.id).toMatch(/^sub_[0-9a-f]{32}$/);
    const refreshed = await sub(`${TEST_HOOK}/k7`, SECRET, 60_000);
    expect(refreshed.result!.id).toBe(first.result!.id);
    expect(Date.parse(refreshed.result!.refreshBefore)).toBeLessThan(Date.parse(first.result!.refreshBefore));

    const directory = () =>
      withOwnerTenant(k.orgId, async (db) =>
        (await db.query<{ subscription_id: string }>("SELECT subscription_id FROM public.event_subscribers WHERE org_id = $1", [k.orgId])).rows.map(
          (r) => r.subscription_id,
        ),
      );
    expect(await directory()).toContain(first.result!.id);

    const unsubscribe = () =>
      mcpRequest(token, "events/unsubscribe", { name: "order.created", arguments: {}, delivery: { url: `${TEST_HOOK}/k7` } }, "order.created");
    expect((await unsubscribe()).error).toBeUndefined();
    expect(await directory()).not.toContain(first.result!.id);
    expect((await unsubscribe()).error?.code).toBe(EVENTS_ERRORS.NotFound);
  });

  it("EV-8. a webhook subscriber receives the event through the queue, signed; the row is then published", async () => {
    const l = c.lahore;
    const subscriber = l.member;
    const res = await mcpRequest<{ id: string }>(
      subscriber.conn.token,
      "events/subscribe",
      { name: "order.created", arguments: {}, delivery: { mode: "webhook", url: `${TEST_HOOK}/ev8`, secret: SECRET }, cursor: null },
      "order.created",
    );
    expect(res.error, JSON.stringify(res.error)).toBeUndefined();

    const created = await order(l, l.admin.conn.token);
    const event = (await outbox(l)).find((r) => r.dedupe_key === created.order_number)!;
    const inbox = objectOf(l, subscriber.user.userId);
    const delivery = await waitFor(async () => (await inbox.testInbox()).find((d) => d.body.includes(event.event_id)), "the webhook delivery");

    const body = JSON.parse(delivery.body) as EventOccurrence;
    expect(body).toMatchObject({ eventId: event.event_id, name: "order.created", data: { order_number: created.order_number } });
    expect(delivery.headers["x-mcp-subscription-id"]).toBe(res.result!.id);
    // The receiver can verify it with the secret it gave us.
    const key = await crypto.subtle.importKey("raw", webhookSecretKey(SECRET)!, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const mac = Uint8Array.from(atob(delivery.headers["webhook-signature"]!.slice(3)), (ch) => ch.charCodeAt(0));
    const signed = new TextEncoder().encode(`${delivery.headers["webhook-id"]}.${delivery.headers["webhook-timestamp"]}.${delivery.body}`);
    expect(await crypto.subtle.verify("HMAC", key, mac, signed)).toBe(true);

    await waitFor(async () => ((await outbox(l)).find((r) => r.event_id === event.event_id)?.published ? true : undefined), "published_at");
    // Exactly once, even though the queue delivers at least once.
    expect((await inbox.testInbox()).filter((d) => d.body.includes(event.event_id))).toHaveLength(1);
  });

  it("EV-9. list_recent_events: newest first, small pages, read-only, foreign cursor refused", async () => {
    const k = c.karachi;
    const token = k.member.conn.token;
    const all = (await outbox(k)).reverse();
    const first = await callTool(token, "list_recent_events", { limit: 1 });
    expect(refused(first), textOf(first)).toBe(false);
    const page1 = first.result!.structuredContent as { events: EventOccurrence[]; next_cursor: string | null; next_steps: Record<string, string> };
    expect(page1.events.map((e) => e.eventId)).toEqual([all[0]!.event_id]);
    expect(page1.next_cursor).not.toBeNull();
    expect(page1.next_steps["sales.threshold_reached"]).toMatch(/generate_sales_report/);

    const second = await callTool(token, "list_recent_events", { limit: 1, cursor: page1.next_cursor });
    expect((second.result!.structuredContent as { events: EventOccurrence[] }).events.map((e) => e.eventId)).toEqual([all[1]!.event_id]);

    const onlyOrders = await callTool(token, "list_recent_events", { name: "sales.threshold_reached" });
    expect((onlyOrders.result!.structuredContent as { events: EventOccurrence[] }).events.every((e) => e.name === "sales.threshold_reached")).toBe(true);

    expect((await callTool(token, "list_recent_events", { cursor: "forged" })).result?.isError).toBe(true);
    expect(refused(await callTool(token, "list_recent_events", { limit: 21 }))).toBe(true);

    const tools = await mcpRequest<{ tools: Array<{ name: string; annotations?: Record<string, boolean> }> }>(token, "tools/list", {});
    const tool = tools.result!.tools.find((t) => t.name === "list_recent_events")!;
    expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
  });
});
