/**
 * Step 15: the TRANSACTIONAL OUTBOX (db/migrations/0017).
 *
 *   create_order / submit_draft
 *     forTenant: BEGIN
 *       createOrder(...)                    the order and its lines
 *       recordOrderEvents(...)              order.created (+ sales.threshold_reached
 *                                           if this order made the month reach the
 *                                           company's threshold): rows in event_outbox
 *       requeueStale(...)                   older events whose queue send was lost
 *     COMMIT  (or ROLLBACK: the order AND its events vanish together)
 *   then publishEvents(): one queue message per event, AFTER the commit.
 *
 * So a rolled-back order never sends an event, a slow subscriber never slows
 * the tool (the queue consumer delivers), and a failed queue send loses
 * nothing: the row stays unpublished, events/poll and list_recent_events read
 * it straight from the table, and the next write call for the company queues
 * it again (requeueStale).
 *
 * Every function here runs inside forTenant(): the company is db.orgId, from
 * the verified token, and row-level security is on.
 */
import { z } from "zod";
import type { EventName, EventOccurrence, OrderCreated, ThresholdReached } from "./events";
import type { CreatedOrder } from "./orders";
import { QUERIES } from "./queries";
import { DEFAULT_SETTINGS } from "./settings";
import type { CallContext } from "./identity";
import { newEnvelope, tenantLog, type TenantDb } from "./tenant";
import { currentTraceId, traceIdSchema, withSpan } from "./tracing";

/** At most this many stale events are re-queued per write call (keeps the call short). */
export const REQUEUE_LIMIT = 20;

/** An event the queue carries: only the id and the tenant envelope, never the payload. */
export const eventMessageSchema = z.object({
  eventId: z.string().uuid(),
  orgId: z.string().min(1),
  userId: z.string().min(1),
  requestId: z.string().min(1),
  // Step 17: the publishing request's trace id (src/tracing.ts), optional.
  traceId: traceIdSchema.optional(),
});
export type EventMessage = z.infer<typeof eventMessageSchema>;

/** A pending event: its id and who caused it (for the envelope). */
export interface PendingEvent {
  eventId: string;
  causedBy: string;
}

async function insertEvent(db: TenantDb, name: EventName, dedupeKey: string, data: object, causedBy: string): Promise<string | undefined> {
  const rows = await db.query<{ event_id: string }>(QUERIES.eventInsert, [
    db.orgId,
    crypto.randomUUID(),
    name,
    dedupeKey,
    JSON.stringify(data),
    causedBy,
  ]);
  return rows[0]?.event_id;
}

/**
 * The events a new order causes, written in the order's own transaction.
 * Returns the ids of the events that were NEW (a repeat inserts nothing).
 *
 * sales.threshold_reached: the month's total INCLUDING this order is compared
 * with the company's sales_threshold (0 = off). The outbox's unique key on
 * (company, name, month) means the month's first order at or over the line
 * fires it and every later one inserts nothing: one alert per month. Orders
 * of one company are serialized by createOrder's advisory lock, so two orders
 * at once can't both see "not yet".
 */
export async function recordOrderEvents(db: TenantDb, order: CreatedOrder, causedBy: string): Promise<string[]> {
  const settings = (
    await db.query<{ currency: string; sales_threshold: number }>(QUERIES.settingsGet, [db.orgId])
  )[0] ?? { currency: DEFAULT_SETTINGS.currency, sales_threshold: DEFAULT_SETTINGS.sales_threshold };

  const created: string[] = [];
  const orderEvent: OrderCreated = {
    order_number: order.order_number,
    order_date: order.order_date,
    total: order.total,
    currency: settings.currency,
    customer: order.customer, // already wrapped «like this» by createOrder
  };
  const orderId = await insertEvent(db, "order.created", order.order_number, orderEvent, causedBy);
  if (orderId) created.push(orderId);

  const threshold = Number(settings.sales_threshold);
  if (threshold > 0) {
    const month = order.order_date.slice(0, 7);
    const total = Number((await db.query<{ total: number }>(QUERIES.monthSales, [db.orgId, `${month}-01`]))[0]?.total ?? 0);
    if (total >= threshold) {
      const thresholdEvent: ThresholdReached = { month, total, threshold, currency: settings.currency };
      const id = await insertEvent(db, "sales.threshold_reached", month, thresholdEvent, causedBy);
      if (id) created.push(id);
    }
  }
  return created;
}

/** Events committed earlier whose queue send may have been lost (see the query). */
export async function requeueStale(db: TenantDb): Promise<PendingEvent[]> {
  const rows = await db.query<{ event_id: string; caused_by: string }>(QUERIES.eventsRequeue, [db.orgId, REQUEUE_LIMIT]);
  return rows.map((r) => ({ eventId: r.event_id, causedBy: r.caused_by }));
}

/**
 * Hands events to the queue, AFTER the transaction committed. Never throws:
 * the order is already saved, and an event that isn't queued now stays
 * unpublished in the outbox, where polling sees it and requeueStale finds it.
 * Each message carries the tenant envelope (company, the user who caused it,
 * this request), never the payload.
 */
export async function publishEvents(ctx: CallContext, queue: Queue<EventMessage>, pending: PendingEvent[]): Promise<boolean> {
  if (pending.length === 0) return true;
  const { orgId, requestId } = newEnvelope(ctx);
  try {
    const traceId = currentTraceId();
    await withSpan("queue.send", { "messaging.destination": "events", "messaging.batch.message_count": pending.length }, () =>
      queue.sendBatch(pending.map((p) => ({ body: { eventId: p.eventId, orgId, userId: p.causedBy, requestId, ...(traceId ? { traceId } : {}) } }))),
    );
    return true;
  } catch {
    tenantLog(ctx, `events: queue send failed for ${pending.length} event(s); they stay in the outbox and are re-queued later`);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Reading events (events/poll, list_recent_events, the consumer)
// ---------------------------------------------------------------------------

export interface OutboxRow extends Record<string, unknown> {
  seq: string;
  event_id: string;
  name: EventName;
  data: Record<string, unknown>;
  timestamp: string;
}

/** A cursor is the outbox seq, opaque to clients ("c" + base64), so they don't rely on its form. */
export function encodeCursor(seq: string): string {
  return `c${btoa(`seq:${seq}`)}`;
}

/** The seq inside a cursor, or undefined for a cursor this server didn't make. */
export function decodeCursor(cursor: string): string | undefined {
  if (!cursor.startsWith("c")) return undefined;
  try {
    const m = /^seq:(\d{1,18})$/.exec(atob(cursor.slice(1)));
    return m?.[1];
  } catch {
    return undefined;
  }
}

/** The occurrence every delivery mode shows (Events spec, EventOccurrence). */
export function toOccurrence(row: OutboxRow, withCursor: boolean): EventOccurrence {
  return {
    eventId: row.event_id,
    name: row.name,
    timestamp: row.timestamp,
    data: row.data,
    ...(withCursor ? { cursor: encodeCursor(row.seq) } : {}),
  };
}

/** Events after a seq, oldest first, one extra to learn whether more remain. */
export async function eventsAfter(
  db: TenantDb,
  afterSeq: string,
  name: EventName | null,
  notBefore: Date | null,
  limit: number,
): Promise<{ rows: OutboxRow[]; hasMore: boolean }> {
  const rows = await db.query<OutboxRow>(QUERIES.eventsAfter, [db.orgId, afterSeq, name, notBefore?.toISOString() ?? null, limit + 1]);
  return { rows: rows.slice(0, limit), hasMore: rows.length > limit };
}

/** The newest seq in the company (0 when it has no events yet). */
export async function latestSeq(db: TenantDb): Promise<string> {
  return (await db.query<{ seq: string }>(QUERIES.eventsLatestSeq, [db.orgId]))[0]?.seq ?? "0";
}

/** Recent events, newest first, one extra to learn whether older ones remain. */
export async function recentEvents(
  db: TenantDb,
  beforeSeq: string | null,
  name: EventName | null,
  limit: number,
): Promise<{ rows: OutboxRow[]; hasMore: boolean }> {
  const rows = await db.query<OutboxRow>(QUERIES.eventsRecent, [db.orgId, beforeSeq, name, limit + 1]);
  return { rows: rows.slice(0, limit), hasMore: rows.length > limit };
}
