/**
 * Step 15: the ONE place the server speaks the MCP Events extension
 * (io.modelcontextprotocol/events, Beta, SEP-3415), on the same SDK hooks as
 * src/tasks.ts (the SDK has no Events server module):
 *
 *   capability          capabilities.extensions["io.modelcontextprotocol/events"] = {}
 *   events/list         the two events, their delivery modes and JSON Schemas
 *   events/poll         POLL delivery: events after a cursor, read from the outbox
 *   events/subscribe    WEBHOOK delivery: register (or refresh) a URL + secret
 *   events/unsubscribe  remove it
 *   events/stream       PUSH delivery: refused with Unsupported (-32026). A push
 *                       stream is one long-lived response with heartbeats; this
 *                       server is stateless (every request may reach a different
 *                       copy) and a Worker request isn't meant to stay open for
 *                       hours. Poll covers the same need; see NOTES.md.
 *
 * Who sees what: every method acts ONLY for the caller's company and user,
 * from the verified token (requireIdentity). Events are read through
 * forTenant() (row-level security on), subscriptions are stored in the
 * caller's own UserState Durable Object, and subscriptions take NO arguments,
 * so no request can name another company or user.
 */
import { env } from "cloudflare:workers";
import { ProtocolError, ProtocolErrorCode, type McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { EVENT_NAMES, EVENTS, EVENTS_EXTENSION_ID, jsonSchema, noArgumentsSchema, type EventName } from "./events";
import { requireIdentity, type CallContext } from "./identity";
import { decodeCursor, encodeCursor, eventsAfter, latestSeq, toOccurrence } from "./outbox";
import { QUERIES } from "./queries";
import { forTenant, tenantLog } from "./tenant";
import { requireWriteSlot, userStateFor } from "./user-state-client";
import { checkWebhookUrl, checkWebhookUrlShape, fetchSender, webhookHeaders, webhookSecretKey } from "./webhook";

/** Events spec error codes (provisional in SEP-3415). */
export const EVENTS_ERRORS = {
  NotFound: -32023,
  Forbidden: -32024,
  ResourceExhausted: -32025,
  Unsupported: -32026,
  CallbackEndpointError: -32027,
} as const;

/** How often a poller should come back when nothing is waiting. */
export const NEXT_POLL_MS = 10_000;
/** Events per poll: default and most. */
export const DEFAULT_MAX_EVENTS = 50;
export const MAX_MAX_EVENTS = 100;
/** A webhook subscription lasts this long unless refreshed (default, and the most granted). */
export const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** At most this many webhook subscriptions per user (both events, a few endpoints). */
export const MAX_SUBSCRIPTIONS_PER_USER = 10;

// ---------------------------------------------------------------------------
// Shared checks
// ---------------------------------------------------------------------------

/** A known event name, or NotFound with data.kind "event" (the spec's form). */
function knownEvent(name: string): EventName {
  if (!(EVENT_NAMES as readonly string[]).includes(name)) {
    throw new ProtocolError(EVENTS_ERRORS.NotFound, `Unknown event: ${name.slice(0, 60)}`, { kind: "event" });
  }
  return name as EventName;
}

/** Subscriptions take no arguments: the company is always the caller's own. */
function noArguments(args: unknown): void {
  if (args !== undefined && !noArgumentsSchema.safeParse(args).success) {
    throw new ProtocolError(
      ProtocolErrorCode.InvalidParams,
      "This server's events take no arguments: you always receive your own company's events.",
    );
  }
}

/**
 * The deterministic subscription id the spec asks for: the same principal
 * (company + user), URL, event and arguments always give the same id, so a
 * second subscribe REFRESHES instead of duplicating. Not a capability: knowing
 * it lets nobody do anything, because every method checks the caller.
 */
export async function subscriptionIdFor(orgId: string, userId: string, url: string, name: EventName): Promise<string> {
  const key = JSON.stringify([orgId, userId, url, name, {}]);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
  return `sub_${[...digest.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * TEST-ONLY allowlist of webhook hosts that skip the DNS lookup and the
 * challenge (the spec's "server-configured allowlist" path). Set only in
 * vitest.config.ts; never in cloudflare.config.ts (test/events-protocol.test.ts
 * checks), so a deployed server always looks up and verifies every endpoint.
 */
function testAllowlist(): Set<string> {
  const raw = (env as unknown as { TEST_WEBHOOK_HOSTS?: string }).TEST_WEBHOOK_HOSTS ?? "";
  return new Set(raw.split(",").map((h) => h.trim()).filter(Boolean));
}

/**
 * The endpoint proves it wants these events: we POST a signed `verification`
 * envelope and it must answer 2xx with the challenge in its body. Redirects
 * are not followed. Failure -> CallbackEndpointError with data.reason.
 */
async function verifyEndpoint(url: string, secret: string, subscriptionId: string): Promise<void> {
  const challenge = crypto.randomUUID();
  const body = JSON.stringify({ type: "verification", challenge });
  const headers = await webhookHeaders(secret, subscriptionId, `msg_verification_${crypto.randomUUID()}`, body);
  let status: number;
  let text: string;
  try {
    const res = await fetchSender(url, { headers, body });
    status = res.status;
    text = status >= 200 && status < 300 ? (await res.text()).slice(0, 4096) : "";
  } catch (error) {
    const reason = error instanceof Error && error.name === "TimeoutError" ? "timeout" : "connection_refused";
    throw new ProtocolError(EVENTS_ERRORS.CallbackEndpointError, "The webhook endpoint could not be reached.", { reason });
  }
  if (status >= 300) {
    const reason = status >= 500 ? "http_5xx" : "http_4xx";
    throw new ProtocolError(EVENTS_ERRORS.CallbackEndpointError, `The webhook endpoint answered ${status}.`, { reason });
  }
  if (!text.includes(challenge)) {
    throw new ProtocolError(EVENTS_ERRORS.CallbackEndpointError, "The webhook endpoint did not echo the challenge.", { reason: "challenge_failed" });
  }
}

// ---------------------------------------------------------------------------
// The protocol methods
// ---------------------------------------------------------------------------

const listParams = z.object({ cursor: z.string().max(200).optional() }).passthrough();

const pollParams = z.object({
  name: z.string().min(1).max(100),
  arguments: z.unknown().optional(),
  cursor: z.string().max(200).nullable().optional(),
  maxAgeMs: z.number().int().min(0).optional(),
  maxEvents: z.number().int().min(1).optional(),
});

const webhookDelivery = z.object({
  mode: z.literal("webhook"),
  url: z.string().min(1).max(2048),
  secret: z.string().min(1).max(200),
});

const subscribeParams = z.object({
  name: z.string().min(1).max(100),
  arguments: z.unknown().optional(),
  delivery: z.object({ mode: z.string(), url: z.string(), secret: z.string().optional() }).passthrough(),
  cursor: z.string().max(200).nullable().optional(),
  maxAgeMs: z.number().int().min(0).optional(),
  ttlMs: z.number().int().min(0).nullable().optional(),
});

const unsubscribeParams = z.object({
  name: z.string().min(1).max(100),
  arguments: z.unknown().optional(),
  delivery: z.object({ url: z.string().min(1).max(2048) }).passthrough(),
});

/** What the events/list result holds for one event (Events spec: EventDescriptor). */
export function eventDescriptors() {
  return EVENT_NAMES.map((name) => ({
    name,
    title: EVENTS[name].title,
    description: EVENTS[name].description,
    delivery: ["poll", "webhook"],
    inputSchema: jsonSchema(noArgumentsSchema),
    payloadSchema: jsonSchema(EVENTS[name].payload),
  }));
}

/** events/poll, exported for the fallback tool's tests. */
export async function pollEvents(ctx: CallContext, params: z.infer<typeof pollParams>) {
  const name = knownEvent(params.name);
  noArguments(params.arguments);
  const maxEvents = Math.min(params.maxEvents ?? DEFAULT_MAX_EVENTS, MAX_MAX_EVENTS);
  let afterSeq: string | undefined;
  if (params.cursor !== undefined && params.cursor !== null) {
    afterSeq = decodeCursor(params.cursor);
    if (afterSeq === undefined) throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Unknown cursor: start again with cursor null.");
  }
  const notBefore = params.maxAgeMs !== undefined ? new Date(Date.now() - params.maxAgeMs) : null;
  return forTenant(ctx, async (db) => {
    // cursor null = "from now": no events, just a cursor at the newest one.
    if (afterSeq === undefined) {
      return { events: [], cursor: encodeCursor(await latestSeq(db)), truncated: false, hasMore: false, nextPollMs: NEXT_POLL_MS };
    }
    const { rows, hasMore } = await eventsAfter(db, afterSeq, name, notBefore, maxEvents);
    // The new cursor is the last event's seq; with none, it stays where it was.
    const cursor = encodeCursor(rows.length > 0 ? rows[rows.length - 1]!.seq : afterSeq);
    return {
      events: rows.map((r) => toOccurrence(r, false)),
      cursor,
      truncated: false,
      hasMore,
      nextPollMs: NEXT_POLL_MS,
    };
  });
}

/** Serves the Events extension on one per-request server (call before it connects). */
export function attachEvents(mcp: McpServer): void {
  const server = mcp.server;

  server.setRequestHandler("events/list", { params: listParams }, async () => ({ events: eventDescriptors() }));

  server.setRequestHandler("events/poll", { params: pollParams }, async (params, ctx: ServerContext) => {
    try {
      return await pollEvents(ctx, params);
    } catch (error) {
      if (error instanceof ProtocolError) throw error;
      tenantLog(ctx, "events/poll: could not read events");
      throw new ProtocolError(ProtocolErrorCode.InternalError, "Events could not be read right now. Try again in a moment.");
    }
  });

  server.setRequestHandler("events/stream", { params: z.object({}).passthrough() }, async () => {
    throw new ProtocolError(
      EVENTS_ERRORS.Unsupported,
      "Push delivery (events/stream) is not offered by this server. Use events/poll, a webhook (events/subscribe), or the list_recent_events tool.",
      { feature: "delivery", mode: "push" },
    );
  });

  server.setRequestHandler("events/subscribe", { params: subscribeParams }, async (params, ctx: ServerContext) => {
    const { orgId, userId } = requireIdentity(ctx);
    await requireWriteSlot(ctx, "events/subscribe"); // step 16: first, like the write tools
    const name = knownEvent(params.name);
    noArguments(params.arguments);
    if (params.delivery.mode !== "webhook") {
      throw new ProtocolError(EVENTS_ERRORS.Unsupported, `Delivery mode ${String(params.delivery.mode).slice(0, 20)} is not offered by events/subscribe; use webhook.`, {
        feature: "delivery",
      });
    }
    const delivery = webhookDelivery.safeParse(params.delivery);
    if (!delivery.success) throw new ProtocolError(ProtocolErrorCode.InvalidParams, "delivery needs mode \"webhook\", an https url and a secret.");
    const { url, secret } = delivery.data;
    if (!webhookSecretKey(secret)) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, "secret must be whsec_ followed by base64 of 24 to 64 random bytes.");
    }

    // The URL check (https, not private or local), then the endpoint's consent.
    const allowlisted = testAllowlist().has(checkWebhookUrlShape(url).ok ? new URL(url).hostname : "");
    const check = allowlisted ? checkWebhookUrlShape(url) : await checkWebhookUrl(url);
    if (!check.ok) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Webhook URL refused: ${check.reason}.`);

    const id = await subscriptionIdFor(orgId, userId, url, name);
    const userState = userStateFor(ctx);
    const existing = await userState.listSubscriptions();
    if (!existing.some((s) => s.id === id) && existing.length >= MAX_SUBSCRIPTIONS_PER_USER) {
      throw new ProtocolError(EVENTS_ERRORS.ResourceExhausted, `At most ${MAX_SUBSCRIPTIONS_PER_USER} webhook subscriptions per user.`, {
        limit: "subscriptions",
        max: MAX_SUBSCRIPTIONS_PER_USER,
      });
    }
    if (!allowlisted) await verifyEndpoint(url, secret, id);

    // Granted lifetime: what the client asked for, at most 7 days (null asks for "no expiry"; we still cap it).
    const ttl = Math.min(params.ttlMs ?? DEFAULT_TTL_MS, MAX_TTL_MS);
    const refreshBefore = Date.now() + ttl;
    let cursor: string;
    try {
      await userState.putSubscription({ id, name, url, secret, refresh_before: refreshBefore });
      cursor = await forTenant(ctx, async (db) => {
        await db.query(QUERIES.subscriberInsert, [db.orgId, id, userId, name]);
        return encodeCursor(await latestSeq(db));
      });
    } catch {
      tenantLog(ctx, "events/subscribe: subscription not saved");
      throw new ProtocolError(ProtocolErrorCode.InternalError, "The subscription could not be saved right now. Try again in a moment.");
    }
    tenantLog(ctx, `events/subscribe: ${name} webhook subscription ${id} saved`);
    return {
      id,
      refreshBefore: new Date(refreshBefore).toISOString(),
      cursor,
      // Webhooks start from now: a resume cursor can't be replayed by webhook (poll for older events).
      truncated: params.cursor !== undefined && params.cursor !== null,
    };
  });

  server.setRequestHandler("events/unsubscribe", { params: unsubscribeParams }, async (params, ctx: ServerContext) => {
    const { orgId, userId } = requireIdentity(ctx);
    await requireWriteSlot(ctx, "events/unsubscribe"); // step 16: first, like the write tools
    const name = knownEvent(params.name);
    noArguments(params.arguments);
    const id = await subscriptionIdFor(orgId, userId, params.delivery.url, name);
    let removed: boolean;
    try {
      removed = await userStateFor(ctx).removeSubscription(id);
      await forTenant(ctx, (db) => db.query(QUERIES.subscriberDelete, [db.orgId, id, userId]));
    } catch {
      tenantLog(ctx, "events/unsubscribe: could not remove the subscription");
      throw new ProtocolError(ProtocolErrorCode.InternalError, "The subscription could not be removed right now. Try again in a moment.");
    }
    if (!removed) throw new ProtocolError(EVENTS_ERRORS.NotFound, "No such subscription.", { kind: "subscription" });
    tenantLog(ctx, `events/unsubscribe: ${name} subscription ${id} removed`);
    return {};
  });

  server.registerCapabilities({ extensions: { [EVENTS_EXTENSION_ID]: {} } });
}
