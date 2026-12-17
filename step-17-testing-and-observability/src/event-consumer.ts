/**
 * Step 15: the queue CONSUMER that delivers events to webhook subscribers
 * (the Worker's queue() handler in src/index.ts routes the events queue here).
 *
 * A message carries only { eventId, orgId, userId, requestId }: the event's id
 * and the tenant envelope, never the payload. For each message:
 *
 *   1. the company: its tier and database from D1 (resolveServiceContext). The
 *      work runs as the events SERVICE identity, because an event is a company
 *      fact, not one person's action; not set up -> nothing is read or sent.
 *   2. the event: read from THIS company's outbox (forTenant: row-level security
 *      on, org_id = $1). Missing (another company's id, a forged message) or
 *      already published (a duplicate message) -> ack, nothing sent.
 *   3. the subscribers: this company's directory rows for this event name only.
 *      Another company's subscribers can't be in the result (RLS and $1).
 *   4. authority at run time: EACH subscriber's membership is re-checked in D1
 *      right now. Someone removed since they subscribed gets nothing, and their
 *      subscriptions are removed (directory row and Durable Object record).
 *   5. delivery: in the subscriber's own UserState Durable Object
 *      (org:<orgId>:user:<userId>), which sends at most once per event.
 *   6. if no subscriber needs a retry: published_at is set and the message acked.
 *      Otherwise the message is retried; the ones already delivered are skipped
 *      next time (the object remembers them), so a retry never duplicates.
 *
 * Delivery is AT LEAST ONCE, so every step above is safe to repeat. Each
 * message is acked or retried on its own, never the whole batch.
 * The dead-letter queue's consumer gives up on an event: it marks it published
 * (so it isn't re-queued forever) and logs it. Polling still shows it.
 */
import { backgroundContext, type CallContext } from "./identity";
import { eventMessageSchema, toOccurrence, type EventMessage, type OutboxRow } from "./outbox";
import { QUERIES } from "./queries";
import { forTenant, resolveEnvelope, resolveServiceContext, tenantLog } from "./tenant";
import type { EventOccurrence } from "./events";
import type { DeliveryResult } from "./user-state";
import { userStateFor } from "./user-state-client";
import { noteParentTrace, withSpan } from "./tracing";

/** The queue names in cloudflare.config.ts. The step number keeps other steps from taking these messages. */
export const EVENTS_QUEUE = "learn-mcp-step-17-events";
export const EVENTS_DLQ = "learn-mcp-step-17-events-dlq";

/** At most this many subscribers per event per message (a company has a handful). */
export const MAX_SUBSCRIBERS = 200;

/** Sends one event to one subscription. A seam: the tests pass a recorder instead. */
export type Deliver = (ctx: CallContext, subscriptionId: string, occurrence: EventOccurrence) => Promise<DeliveryResult>;

/** The real one: the subscriber's own Durable Object. */
export const deliverThroughUserState: Deliver = (ctx, subscriptionId, occurrence) =>
  userStateFor(ctx).deliverEvent(subscriptionId, occurrence);

export type Outcome = "ack" | "retry";

/** Handles one delivered batch: each message is acked or retried on its own. */
export async function handleEventBatch(batch: MessageBatch<unknown>, env: Env, deliver: Deliver = deliverThroughUserState): Promise<void> {
  const deadLetters = batch.queue === EVENTS_DLQ;
  for (const message of batch.messages) {
    // Step 17: one span per message, linked to the request that published it.
    const outcome = await withSpan("queue.consume", { "messaging.destination": batch.queue }, () =>
      handleEventMessage(message.body, env.AUTH_DB, deadLetters, deliver),
    );
    if (outcome === "retry") message.retry();
    else message.ack();
  }
}

/** One message. Exported for the tests. */
export async function handleEventMessage(body: unknown, authDb: D1Database, deadLetter: boolean, deliver: Deliver): Promise<Outcome> {
  const parsed = eventMessageSchema.safeParse(body);
  if (!parsed.success) {
    console.error("event-consumer: malformed message acked without delivery");
    return "ack";
  }
  const message: EventMessage = parsed.data;
  noteParentTrace(message.traceId);

  const service = await resolveServiceContext(authDb, message.orgId, message.requestId);
  if (!service) {
    console.error(`org:${message.orgId} event-consumer: company not set up, event not delivered`);
    return "ack";
  }
  const serviceCtx = backgroundContext(service);

  try {
    if (deadLetter) {
      await forTenant(serviceCtx, (db) => db.query(QUERIES.eventMarkPublished, [db.orgId, message.eventId]));
      tenantLog(serviceCtx, `event-consumer: gave up delivering event ${message.eventId} after retries (still listed for polling)`);
      return "ack";
    }

    const row = (
      await forTenant(serviceCtx, (db) => db.query<OutboxRow & { published: boolean }>(QUERIES.eventById, [db.orgId, message.eventId]))
    )[0];
    if (!row) {
      tenantLog(serviceCtx, "event-consumer: event not found in this company, acked without delivery");
      return "ack";
    }
    if (row.published) return "ack"; // a duplicate message: every subscriber already has it

    const subscribers = await forTenant(serviceCtx, (db) =>
      db.query<{ subscription_id: string; user_id: string }>(QUERIES.subscribersFor, [db.orgId, row.name, MAX_SUBSCRIBERS]),
    );
    const occurrence = toOccurrence(row, true);

    let retry = false;
    for (const sub of subscribers) {
      // Authority at run time: is the subscriber STILL a member, right now?
      const member = await resolveEnvelope(authDb, { orgId: message.orgId, userId: sub.user_id, requestId: message.requestId });
      if (!member.ok) {
        await forTenant(serviceCtx, (db) => db.query(QUERIES.subscriberDeleteUser, [db.orgId, sub.user_id]));
        tenantLog(serviceCtx, "event-consumer: a subscriber is no longer a member; their subscriptions were removed");
        continue;
      }
      const subscriberCtx = backgroundContext(member.tenant);
      let result: DeliveryResult;
      try {
        result = await deliver(subscriberCtx, sub.subscription_id, occurrence);
      } catch {
        result = "retry";
      }
      if (result === "gone") {
        // The object no longer has it (expired, unsubscribed, or its URL became unsafe): drop the directory row.
        await forTenant(serviceCtx, (db) => db.query(QUERIES.subscriberDelete, [db.orgId, sub.subscription_id, sub.user_id]));
      }
      if (result === "retry") retry = true;
    }

    if (retry) return "retry";
    await forTenant(serviceCtx, (db) => db.query(QUERIES.eventMarkPublished, [db.orgId, message.eventId]));
    return "ack";
  } catch {
    // Neon or a Durable Object unreachable: the next attempt may work.
    tenantLog(serviceCtx, "event-consumer: delivery failed, will retry");
    return "retry";
  }
}
