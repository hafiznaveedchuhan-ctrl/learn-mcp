import { DurableObject } from "cloudflare:workers";
import type { EventOccurrence } from "./events";
import { checkWebhookUrl, classifyResponse, dohResolver, fetchSender, webhookHeaders, type Resolver, type Sender } from "./webhook";

/**
 * Step 11: UserState, ONE Durable Object per signed-in user in one company.
 *
 * Its name is "org:<orgId>:user:<userId>", built by tenantObjectName() in
 * src/tenant.ts from the VERIFIED token (src/user-state-client.ts), never from
 * tool input. Every request for that name reaches this one object, which runs
 * one request at a time, so its reads and writes are strongly consistent: two
 * parallel tool calls can't both read a stale count.
 *
 * It holds small, short-lived state that is not a business record:
 *   - the user's draft order, built over several tool calls (add_to_draft,
 *     view_draft, clear_draft, submit_draft); the ORDER itself is written to
 *     Neon by submit_draft, which stays the source of truth;
 *   - the user's write calls in the last minute, for the rate limit;
 *   - step 15: the user's EVENT SUBSCRIPTIONS (webhook URL and secret) and a
 *     record of which events each one already received, so a duplicate queue
 *     message is delivered once. The company's subscriber directory in Neon
 *     (event_subscribers, 0017) only says WHO subscribed; the URL and secret
 *     stay here, with the one user they belong to.
 *
 * Storage is the object's own SQLite (cloudflare.config.ts:
 * exports.durableObject({ storage: "sqlite" })). Nothing is kept in class
 * fields between requests: the object can be evicted when idle, and only its
 * storage survives (README practice question 13).
 */

/** At most this many write-tool calls per user ... */
export const WRITE_LIMIT = 20;
/** ... in any sliding window of this length. */
export const WRITE_WINDOW_MS = 60_000;
/** A draft untouched this long is cleared by the alarm. */
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
/** The same limits as create_order (src/server.ts MAX_ORDER_LINES, quantity 1 to 1000). */
export const MAX_DRAFT_LINES = 20;
export const MAX_LINE_QUANTITY = 1000;

/**
 * The object's own SQLite statements (not Neon: src/queries.ts holds the
 * business SQL that test/query-check.ts checks against Postgres). All values
 * are bound as parameters, never pasted into the text.
 */
const USER_STATE_SQL = {
  createDraft: `CREATE TABLE IF NOT EXISTS draft (
      singleton      INTEGER PRIMARY KEY CHECK (singleton = 1),
      id             TEXT    NOT NULL,
      customer_email TEXT,
      updated_at     INTEGER NOT NULL)`,
  // COLLATE NOCASE: "Tea" and "tea" are one line, the same rule as create_order.
  createLines: `CREATE TABLE IF NOT EXISTS draft_lines (
      line_no  INTEGER PRIMARY KEY AUTOINCREMENT,
      product  TEXT    NOT NULL UNIQUE COLLATE NOCASE,
      quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 1000))`,
  createCalls: "CREATE TABLE IF NOT EXISTS write_calls (at INTEGER NOT NULL)",

  selectDraft: "SELECT id, customer_email, updated_at FROM draft WHERE singleton = 1",
  selectLines: "SELECT product, quantity FROM draft_lines ORDER BY line_no",
  insertDraft: "INSERT INTO draft (singleton, id, customer_email, updated_at) VALUES (1, ?, ?, ?)",
  touchDraft: "UPDATE draft SET updated_at = ?, customer_email = coalesce(?, customer_email) WHERE singleton = 1",
  selectLine: "SELECT quantity FROM draft_lines WHERE product = ?",
  insertLine: "INSERT INTO draft_lines (product, quantity) VALUES (?, ?)",
  updateLine: "UPDATE draft_lines SET quantity = ? WHERE product = ?",
  countLines: "SELECT count(*) AS n FROM draft_lines",
  deleteDraft: "DELETE FROM draft",
  deleteLines: "DELETE FROM draft_lines",

  pruneCalls: "DELETE FROM write_calls WHERE at <= ?",
  windowCalls: "SELECT count(*) AS n, min(at) AS oldest FROM write_calls",
  insertCall: "INSERT INTO write_calls (at) VALUES (?)",

  // Step 15: webhook subscriptions and what each already received.
  createSubscriptions: `CREATE TABLE IF NOT EXISTS event_subscriptions (
      id             TEXT    PRIMARY KEY,
      name           TEXT    NOT NULL,
      url            TEXT    NOT NULL,
      secret         TEXT    NOT NULL,
      refresh_before INTEGER,
      created_at     INTEGER NOT NULL)`,
  createDeliveries: `CREATE TABLE IF NOT EXISTS event_deliveries (
      subscription_id TEXT    NOT NULL,
      event_id        TEXT    NOT NULL,
      at              INTEGER NOT NULL,
      PRIMARY KEY (subscription_id, event_id))`,
  upsertSubscription: `INSERT INTO event_subscriptions (id, name, url, secret, refresh_before, created_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET secret = excluded.secret, refresh_before = excluded.refresh_before`,
  selectSubscription: "SELECT id, name, url, secret, refresh_before FROM event_subscriptions WHERE id = ?",
  selectSubscriptions: "SELECT id, name, url, refresh_before FROM event_subscriptions ORDER BY created_at",
  deleteSubscription: "DELETE FROM event_subscriptions WHERE id = ?",
  deleteSubscriptionDeliveries: "DELETE FROM event_deliveries WHERE subscription_id = ?",
  selectDelivery: "SELECT 1 AS hit FROM event_deliveries WHERE subscription_id = ? AND event_id = ?",
  insertDelivery: "INSERT OR IGNORE INTO event_deliveries (subscription_id, event_id, at) VALUES (?, ?, ?)",
  pruneDeliveries: "DELETE FROM event_deliveries WHERE at < ?",
} as const;

/** How long a delivery is remembered for deduplication (longer than any queue retry). */
export const DELIVERY_MEMORY_MS = 7 * 24 * 60 * 60 * 1000;

/** A webhook subscription as the rest of the server sees it (never with its secret). */
export interface SubscriptionInfo {
  id: string;
  name: string;
  url: string;
  /** Milliseconds since 1970, or null for no expiry. */
  refresh_before: number | null;
}

/**
 * What happened to one event for one subscription:
 *   delivered  the endpoint accepted it (2xx): recorded, never sent again
 *   duplicate  it was delivered before (a repeated queue message): nothing sent
 *   rejected   the endpoint refused THIS event for good (410, 413, a redirect):
 *              recorded, not retried
 *   gone       the subscription doesn't exist any more, expired, or its URL is
 *              now unsafe (it is removed): nothing sent
 *   retry      a timeout, a network error or another status: try again later
 */
export type DeliveryResult = "delivered" | "duplicate" | "rejected" | "gone" | "retry";

export interface DraftLine {
  product: string;
  quantity: number;
}

export interface Draft {
  /** A new uuid for every draft: submit_draft stores it with the order (Neon 0013). */
  id: string;
  customer_email: string | null;
  /** Milliseconds since 1970 (UTC). */
  updated_at: number;
  lines: DraftLine[];
}

export type WriteSlot = { ok: true; remaining: number } | { ok: false; retryAfterMs: number };

export type AddLineResult = { ok: true; draft: Draft } | { ok: false; error: string };

export class UserState extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Runs before any request reaches the object, so the tables always exist.
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(USER_STATE_SQL.createDraft);
      this.ctx.storage.sql.exec(USER_STATE_SQL.createLines);
      this.ctx.storage.sql.exec(USER_STATE_SQL.createCalls);
      this.ctx.storage.sql.exec(USER_STATE_SQL.createSubscriptions);
      this.ctx.storage.sql.exec(USER_STATE_SQL.createDeliveries);
    });
  }

  /**
   * Takes one write slot, or says when the next one frees up. A sliding window:
   * calls older than WRITE_WINDOW_MS are forgotten. Because the object handles
   * one call at a time, 25 simultaneous calls get exactly 20 slots.
   * `now` is for tests only (a moved clock); tools never pass it.
   */
  takeWriteSlot(now: number = Date.now()): WriteSlot {
    const sql = this.ctx.storage.sql;
    sql.exec(USER_STATE_SQL.pruneCalls, now - WRITE_WINDOW_MS);
    const row = sql.exec<{ n: number; oldest: number | null }>(USER_STATE_SQL.windowCalls).one();
    if (row.n >= WRITE_LIMIT) {
      // The oldest call in the window leaves it at oldest + window.
      return { ok: false, retryAfterMs: Math.max(1, (row.oldest ?? now) + WRITE_WINDOW_MS - now) };
    }
    sql.exec(USER_STATE_SQL.insertCall, now);
    return { ok: true, remaining: WRITE_LIMIT - row.n - 1 };
  }

  /** The current draft, or null when there is none. */
  getDraft(): Draft | null {
    const sql = this.ctx.storage.sql;
    const head = sql.exec<{ id: string; customer_email: string | null; updated_at: number }>(USER_STATE_SQL.selectDraft).toArray()[0];
    if (!head) return null;
    const lines = sql.exec<{ product: string; quantity: number }>(USER_STATE_SQL.selectLines).toArray();
    return { ...head, lines: lines.map((l) => ({ product: l.product, quantity: l.quantity })) };
  }

  /**
   * Adds `quantity` of `product` (adding up if the product is already there),
   * and sets the customer when one is given. Starts a draft if there is none.
   * Every change moves the clean-up alarm to 24 hours from now.
   */
  async addLine(product: string, quantity: number, customerEmail?: string, now: number = Date.now()): Promise<AddLineResult> {
    const sql = this.ctx.storage.sql;
    const existing = sql.exec<{ quantity: number }>(USER_STATE_SQL.selectLine, product).toArray()[0];
    if (existing) {
      const total = existing.quantity + quantity;
      if (total > MAX_LINE_QUANTITY) {
        return {
          ok: false,
          error: `The draft already has ${existing.quantity} of this product; adding ${quantity} would make ${total}, over the limit of ${MAX_LINE_QUANTITY} per line. Nothing was changed.`,
        };
      }
    } else {
      const { n } = sql.exec<{ n: number }>(USER_STATE_SQL.countLines).one();
      if (n >= MAX_DRAFT_LINES) {
        return { ok: false, error: `The draft already has ${MAX_DRAFT_LINES} lines, the most an order can have. Nothing was changed.` };
      }
    }

    // All of these writes are one atomic batch: the object's storage commits them together.
    if (this.getDraft() === null) sql.exec(USER_STATE_SQL.insertDraft, crypto.randomUUID(), customerEmail ?? null, now);
    else sql.exec(USER_STATE_SQL.touchDraft, now, customerEmail ?? null);
    if (existing) sql.exec(USER_STATE_SQL.updateLine, existing.quantity + quantity, product);
    else sql.exec(USER_STATE_SQL.insertLine, product, quantity);

    await this.ctx.storage.setAlarm(now + DRAFT_TTL_MS);
    return { ok: true, draft: this.getDraft()! };
  }

  /**
   * Clears the draft. With `expectedId` (submit_draft), only that draft: if the
   * user has meanwhile started a new one, it is kept. Returns true if a draft
   * was cleared.
   */
  async clearDraft(expectedId?: string): Promise<boolean> {
    const draft = this.getDraft();
    if (!draft || (expectedId !== undefined && draft.id !== expectedId)) return false;
    this.ctx.storage.sql.exec(USER_STATE_SQL.deleteLines);
    this.ctx.storage.sql.exec(USER_STATE_SQL.deleteDraft);
    await this.ctx.storage.deleteAlarm();
    return true;
  }

  /**
   * The clean-up alarm. Cloudflare wakes the object for it even when no
   * request arrives. A draft untouched for 24 hours is cleared; a draft touched
   * since the alarm was set gets a new alarm for its own deadline.
   */
  async alarm(): Promise<void> {
    const draft = this.getDraft();
    if (!draft) return;
    const deadline = draft.updated_at + DRAFT_TTL_MS;
    if (Date.now() >= deadline) await this.clearDraft(draft.id);
    else await this.ctx.storage.setAlarm(deadline);
  }

  // -------------------------------------------------------------------------
  // Step 15: event subscriptions (webhook delivery)
  // -------------------------------------------------------------------------

  /**
   * The network seams: the real DNS lookup and POST, except for the hosts in
   * the TEST-ONLY binding TEST_WEBHOOK_HOSTS (set in vitest.config.ts, never in
   * cloudflare.config.ts; test/events-protocol.test.ts checks). For those, the
   * "endpoint" is a small inbox table in this object, so the tests prove a
   * whole delivery (queue -> consumer -> this object -> signed POST) without
   * calling the internet. Unit tests may also replace these two fields inside
   * runInDurableObject.
   */
  send: Sender = (url, init) => (this.isTestHost(url) ? this.recordTestDelivery(url, init) : fetchSender(url, init));
  resolve: Resolver = (host) => (this.testHosts().has(host) ? Promise.resolve(["1.1.1.1"]) : dohResolver(host));

  private testHosts(): Set<string> {
    const raw = (this.env as unknown as { TEST_WEBHOOK_HOSTS?: string }).TEST_WEBHOOK_HOSTS ?? "";
    return new Set(raw.split(",").map((h) => h.trim()).filter(Boolean));
  }

  private isTestHost(url: string): boolean {
    try {
      return this.testHosts().has(new URL(url).hostname);
    } catch {
      return false;
    }
  }

  /**
   * TEST-ONLY endpoint: keeps the POST and answers like a receiver would. The
   * path picks the answer: /gone -> 410, /fail -> 500, anything else -> 200.
   */
  private async recordTestDelivery(url: string, init: { headers: Record<string, string>; body: string }) {
    const sql = this.ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS test_webhook_inbox (n INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT, headers TEXT, body TEXT)");
    sql.exec("INSERT INTO test_webhook_inbox (url, headers, body) VALUES (?, ?, ?)", url, JSON.stringify(init.headers), init.body);
    const path = new URL(url).pathname;
    const status = path.endsWith("/gone") ? 410 : path.endsWith("/fail") ? 500 : 200;
    return { status, text: async () => "" };
  }

  /** TEST-ONLY: what the test endpoint received (empty when no test host is configured). */
  testInbox(): Array<{ url: string; headers: Record<string, string>; body: string }> {
    if (this.testHosts().size === 0) return [];
    const sql = this.ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS test_webhook_inbox (n INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT, headers TEXT, body TEXT)");
    return sql
      .exec<{ url: string; headers: string; body: string }>("SELECT url, headers, body FROM test_webhook_inbox ORDER BY n")
      .toArray()
      .map((r) => ({ url: r.url, headers: JSON.parse(r.headers) as Record<string, string>, body: r.body }));
  }

  /** Adds or refreshes a subscription: a refresh replaces the secret and the expiry. */
  putSubscription(sub: SubscriptionInfo & { secret: string }, now: number = Date.now()): void {
    this.ctx.storage.sql.exec(USER_STATE_SQL.upsertSubscription, sub.id, sub.name, sub.url, sub.secret, sub.refresh_before, now);
  }

  /** Removes a subscription and its delivery record. Returns true if it existed. */
  removeSubscription(id: string): boolean {
    const sql = this.ctx.storage.sql;
    const found = sql.exec(USER_STATE_SQL.selectSubscription, id).toArray().length > 0;
    sql.exec(USER_STATE_SQL.deleteSubscription, id);
    sql.exec(USER_STATE_SQL.deleteSubscriptionDeliveries, id);
    return found;
  }

  /** This user's subscriptions, without their secrets. */
  listSubscriptions(): SubscriptionInfo[] {
    return this.ctx.storage.sql
      .exec<{ id: string; name: string; url: string; refresh_before: number | null }>(USER_STATE_SQL.selectSubscriptions)
      .toArray()
      .map((r) => ({ ...r }));
  }

  /**
   * Delivers ONE event to ONE of this user's webhook subscriptions, at most
   * once. The object runs one request at a time, so two copies of the same
   * queue message can't both pass the "already delivered?" check.
   * The URL is checked again right now (DNS can change since subscribe), and a
   * redirect is never followed.
   */
  async deliverEvent(subscriptionId: string, occurrence: EventOccurrence, now: number = Date.now()): Promise<DeliveryResult> {
    const sql = this.ctx.storage.sql;
    sql.exec(USER_STATE_SQL.pruneDeliveries, now - DELIVERY_MEMORY_MS);
    const sub = sql
      .exec<{ id: string; name: string; url: string; secret: string; refresh_before: number | null }>(USER_STATE_SQL.selectSubscription, subscriptionId)
      .toArray()[0];
    if (!sub || sub.name !== occurrence.name) return "gone";
    if (sub.refresh_before !== null && now > sub.refresh_before) {
      this.removeSubscription(sub.id); // expired: the client didn't refresh in time
      return "gone";
    }
    if (sql.exec(USER_STATE_SQL.selectDelivery, sub.id, occurrence.eventId).toArray().length > 0) return "duplicate";

    const check = await checkWebhookUrl(sub.url, this.resolve);
    if (!check.ok) {
      this.removeSubscription(sub.id);
      return "gone";
    }
    const body = JSON.stringify(occurrence);
    const headers = await webhookHeaders(sub.secret, sub.id, `msg_${crypto.randomUUID()}`, body, now);
    let outcome;
    try {
      outcome = classifyResponse((await this.send(sub.url, { headers, body })).status);
    } catch {
      return "retry"; // timeout or network error
    }
    if (outcome === "retry") return "retry";
    sql.exec(USER_STATE_SQL.insertDelivery, sub.id, occurrence.eventId, now);
    return outcome === "accepted" ? "delivered" : "rejected";
  }
}
