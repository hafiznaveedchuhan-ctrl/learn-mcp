/**
 * Step 20: Stripe (TEST MODE only). The ONLY file that reads the Stripe secrets
 * (ARCHITECTURE.md R7): it opens Checkout sessions and handles Stripe's webhook.
 *
 * Payment happens OUTSIDE the chat (book lessons 17.9 and 20.15): the server
 * creates a Checkout session for the signed-in company, the person pays on
 * Stripe's own page, and Stripe tells the server through the webhook. The plan
 * changes ONLY when the webhook says so, never because a tool or a widget said
 * the person paid.
 *
 * The webhook (POST /stripe/webhook), in order:
 *   1. Verify Stripe's signature on the RAW body (request.text(), never parsed
 *      and re-serialised, which would change the bytes). A bad or missing
 *      signature is a 400 and nothing is read or written.
 *   2. Find the company from OUR record: the Checkout session the server stored
 *      for it (checkout.session.completed), or the subscription stored on its
 *      plan row (customer.subscription.*), through one narrow lookup
 *      (lookupBillingOrg, a SECURITY DEFINER function). NEVER from the event's
 *      metadata, client_reference_id or anything else a client could set.
 *   3. In ONE transaction for that company (forBillingOrg): record the event id
 *      (a repeat delivery stops here, changing nothing), then apply the plan
 *      change unless a NEWER change is already recorded (Stripe does not
 *      deliver in order: an old event arriving late can't undo a new one).
 *   4. Push the new plan to the company's CompanyUsage object, so the next tool
 *      call sees it at once (if that fails, its cache expires in 5 minutes).
 *
 * Logs carry the event type and ids only: never an email, a name or an amount.
 */
import { env } from "cloudflare:workers";
import Stripe from "stripe";
import { requireIdentity, type CallContext } from "./identity";
import { PLANS, paidPlanIdSchema, type PaidPlanId, type PlanId } from "./plans";
import { QUERIES } from "./queries";
import { forBilling, forBillingOrg, lookupBillingOrg, tenantLog } from "./tenant";
import { companyUsageForOrg } from "./user-state-client";

/** The billing env this file reads. The secrets are read nowhere else (R7). */
interface BillingEnv {
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_PRICE_TEAM?: string;
  STRIPE_PRICE_BUSINESS?: string;
  BETTER_AUTH_URL?: string;
}
const billingEnv = () => env as unknown as BillingEnv;

/** Largest webhook body we accept; Stripe events are a few kB. */
const MAX_WEBHOOK_BYTES = 256 * 1024;

const PRICE_ID = /^price_[A-Za-z0-9_]{1,100}$/;
// The same shapes migration 0019 checks: an id that fails them is ignored, so
// Stripe never retries an event the database would refuse forever.
const EVENT_ID = /^evt_[A-Za-z0-9_]{1,200}$/;
const CUSTOMER_ID = /^cus_[A-Za-z0-9_]{1,64}$/;
const SUBSCRIPTION_ID = /^sub_[A-Za-z0-9_]{1,64}$/;
const SESSION_ID = /^cs_[A-Za-z0-9_]{1,200}$/;

/**
 * A Stripe client, or undefined when billing isn't set up. TEST MODE ONLY: a
 * live key (sk_live_ / rk_live_) is refused outright, so this bootcamp server
 * can never move real money. The fetch client looks up `fetch` at call time,
 * so the tests can answer api.stripe.com themselves.
 */
function stripeClient(): Stripe | undefined {
  const key = billingEnv().STRIPE_SECRET_KEY;
  if (!key || !key.startsWith("sk_test_")) return undefined;
  return new Stripe(key, {
    httpClient: Stripe.createFetchHttpClient((input, init) => fetch(input, init)),
    maxNetworkRetries: 1,
  });
}

/** The Stripe price of a paid plan, or undefined when it isn't set up yet. */
function priceFor(plan: PaidPlanId): string | undefined {
  const value = plan === "team" ? billingEnv().STRIPE_PRICE_TEAM : billingEnv().STRIPE_PRICE_BUSINESS;
  return value && PRICE_ID.test(value) && value !== "price_not_set" ? value : undefined;
}

/** The plan a Stripe price belongs to: OUR mapping, never the event's metadata. */
function planForPrice(priceId: string | undefined): PaidPlanId | undefined {
  if (!priceId) return undefined;
  if (priceId === priceFor("team")) return "team";
  if (priceId === priceFor("business")) return "business";
  return undefined;
}

function origin(): string {
  return (billingEnv().BETTER_AUTH_URL ?? "").replace(/\/$/, "");
}

// ---------------------------------------------------------------------------
// 1. Checkout: called by upgrade_plan for the signed-in company
// ---------------------------------------------------------------------------

export type CheckoutResult =
  | { ok: true; url: string; sessionId: string; plan: PaidPlanId }
  | { ok: false; text: string };

/**
 * Opens a Stripe Checkout session for the SIGNED-IN company and records it in
 * Neon against that company, before the URL is handed out. The caller
 * (upgrade_plan) has already checked the user is an owner or admin.
 */
export async function createCheckout(ctx: CallContext, plan: PaidPlanId, currentPlan: PlanId): Promise<CheckoutResult> {
  paidPlanIdSchema.parse(plan);
  if (currentPlan === plan) return { ok: false, text: `Your company is already on the ${PLANS[plan].name} plan. Nothing was changed.` };
  if (currentPlan !== "free") {
    // One subscription per company: switching between paid plans would need
    // Stripe's customer portal, which this step doesn't add (NOTES.md).
    return {
      ok: false,
      text:
        `Your company already pays for the ${PLANS[currentPlan].name} plan. Changing between paid plans isn't available ` +
        "from the chat yet; contact Stockroom support. Nothing was changed.",
    };
  }
  const stripe = stripeClient();
  const price = priceFor(plan);
  if (!stripe || !price) {
    return { ok: false, text: "Billing isn't set up on this server yet, so no checkout was opened. Nothing was changed." };
  }

  const { orgId, userId } = requireIdentity(ctx);
  let session;
  try {
    session = await stripe.checkout.sessions.create({
      mode: "subscription",
      line_items: [{ price, quantity: 1 }],
      success_url: `${origin()}/billing/done?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin()}/plans`,
      // Shown in Stripe's dashboard to help a person find the company. The
      // webhook never trusts it: it uses the session record stored below.
      client_reference_id: orgId,
    });
  } catch {
    tenantLog(ctx, "upgrade_plan: Stripe checkout create failed");
    return { ok: false, text: "Stripe couldn't open a checkout right now. Nothing was changed. Try again in a moment." };
  }
  if (!session.url || !SESSION_ID.test(session.id)) {
    tenantLog(ctx, "upgrade_plan: Stripe returned an unusable session");
    return { ok: false, text: "Stripe couldn't open a checkout right now. Nothing was changed. Try again in a moment." };
  }

  // Record the session against THIS company before anyone can pay it.
  await forBilling(ctx, (db) => db.query(QUERIES.checkoutInsert, [db.orgId, session.id, plan, userId]));
  return { ok: true, url: session.url, sessionId: session.id, plan };
}

// ---------------------------------------------------------------------------
// 2. The webhook
// ---------------------------------------------------------------------------

type Change = { plan: PlanId; status: "active" | "past_due" | "canceled"; customer: string | null; subscription: string | null };

const idOf = (value: unknown, shape: RegExp): string | null => {
  const id = typeof value === "string" ? value : value && typeof value === "object" ? (value as { id?: unknown }).id : undefined;
  return typeof id === "string" && shape.test(id) ? id : null;
};

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** What a webhook did, for the response body and the tests. */
export type WebhookOutcome = "applied" | "duplicate" | "older" | "ignored";

export async function handleStripeWebhook(request: Request): Promise<Response> {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  const secret = billingEnv().STRIPE_WEBHOOK_SECRET;
  const signature = request.headers.get("Stripe-Signature");
  if (!secret || !signature) return json(400, { error: "missing signature" });
  const length = Number(request.headers.get("Content-Length") ?? "0");
  if (length > MAX_WEBHOOK_BYTES) return json(413, { error: "too large" });

  // The RAW body: the signature covers these exact bytes.
  const body = await request.text();
  if (body.length > MAX_WEBHOOK_BYTES) return json(413, { error: "too large" });

  let event: Stripe.Event;
  try {
    // Signature checks need no API key; the SubtleCrypto provider is the
    // default on Workers, and Stripe's 5-minute tolerance stops old replays.
    event = await Stripe.webhooks.constructEventAsync(body, signature, secret);
  } catch {
    console.error("stripe webhook: signature check failed");
    return json(400, { error: "invalid signature" });
  }

  let outcome: WebhookOutcome;
  try {
    outcome = await processEvent(event);
  } catch (error) {
    // A database error: Stripe retries the event later (a 5xx), and the event
    // id was not recorded, because its transaction rolled back.
    const code = typeof (error as { code?: unknown })?.code === "string" ? (error as { code: string }).code : "unknown";
    console.error(`stripe webhook ${event.id} (${event.type}) failed: ${code}`);
    return json(500, { error: "try again" });
  }
  return json(200, { received: true, outcome });
}

/** Finds the company and the change an event means, from OUR records only. */
async function resolveEvent(event: Stripe.Event): Promise<{ orgId: string; change: Change } | undefined> {
  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    if (session.mode !== "subscription" || !SESSION_ID.test(session.id)) return undefined;
    if (session.payment_status !== "paid" && session.payment_status !== "no_payment_required") return undefined;
    const orgId = await lookupBillingOrg("session", session.id);
    if (!orgId) return undefined;
    // The plan the server recorded when it opened this session for this company.
    const rows = await forBillingOrg(orgId, (db) => db.query<{ plan: string }>(QUERIES.checkoutRead, [db.orgId, session.id]));
    const plan = paidPlanIdSchema.safeParse(rows[0]?.plan);
    if (!plan.success) return undefined;
    return { orgId, change: { plan: plan.data, status: "active", customer: idOf(session.customer, CUSTOMER_ID), subscription: idOf(session.subscription, SUBSCRIPTION_ID) } };
  }

  if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
    const subscription = event.data.object;
    if (!SUBSCRIPTION_ID.test(subscription.id)) return undefined;
    const orgId = await lookupBillingOrg("subscription", subscription.id);
    if (!orgId) return undefined;
    const customer = idOf(subscription.customer, CUSTOMER_ID);
    const ended = event.type === "customer.subscription.deleted" || ["canceled", "unpaid", "incomplete_expired"].includes(subscription.status);
    if (ended) return { orgId, change: { plan: "free", status: "canceled", customer, subscription: subscription.id } };
    const plan = planForPrice(subscription.items?.data?.[0]?.price?.id);
    if (!plan) return undefined;
    const status = subscription.status === "past_due" ? "past_due" : "active";
    return { orgId, change: { plan, status, customer, subscription: subscription.id } };
  }

  return undefined;
}

async function processEvent(event: Stripe.Event): Promise<WebhookOutcome> {
  const resolved = EVENT_ID.test(event.id) ? await resolveEvent(event) : undefined;
  if (!resolved) {
    console.error(`stripe webhook ${event.id} (${event.type}): ignored`);
    return "ignored";
  }
  const { orgId, change } = resolved;
  const changedAt = new Date(event.created * 1000);

  const outcome = await forBillingOrg(orgId, async (db): Promise<WebhookOutcome> => {
    const fresh = await db.query(QUERIES.stripeEventInsert, [event.id, event.type]);
    if (fresh.length === 0) return "duplicate";
    const applied = await db.query(QUERIES.planApply, [
      db.orgId,
      change.plan,
      change.status,
      change.customer,
      change.subscription,
      changedAt.toISOString(),
    ]);
    return applied.length > 0 ? "applied" : "older";
  });

  console.error(`org:${orgId} stripe webhook ${event.id} (${event.type}): ${outcome}`);
  if (outcome === "applied") {
    try {
      await companyUsageForOrg(orgId).setPlan(change.plan, changedAt.getTime());
    } catch {
      console.error(`org:${orgId} stripe webhook ${event.id}: usage cache not updated (expires in 5 minutes)`);
    }
  }
  return outcome;
}
