/**
 * Step 20 (README instruction 5): attack the billing, as a reviewer would.
 *
 *   BL-1  a member (not an owner or admin) can't start a checkout
 *   BL-2  an owner/admin gets a checkout recorded for THEIR company (a link for
 *         a plain client, a URL elicitation for one that declared it)
 *   BL-3  a webhook whose metadata names company B changes only company A,
 *         whose session it is (the company comes from our record, never the event)
 *   BL-4  the same event delivered twice is applied once
 *   BL-5  an older event arriving after a newer one changes nothing
 *   BL-6  a bad, missing or tampered signature is a 400 and writes nothing;
 *         an unknown session is acknowledged and changes nothing
 *   BL-7  20 simultaneous calls with 5 units left: exactly 5 run
 *   BL-8  one company's usage never counts against another's
 *   BL-9  a cancellation stops a queued import and a report waiting for confirmation
 *   BL-10 every tool has a price in units; plan and upgrade are free
 *   BL-11 Free has no background work: the call is refused with the plans link, units given back
 *   BL-12 a call that uses 2% or more of the month's units asks first, and asking costs nothing
 *
 * Stripe's API is never reached: globalThis.fetch is answered here for
 * api.stripe.com, and webhooks are signed with the test-only secret from
 * vitest.config.ts using Stripe's own test signer.
 */
import { env } from "cloudflare:workers";
import Stripe from "stripe";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { handleImportMessage } from "../src/import-consumer";
import { NO_BACKGROUND_REASON } from "../src/plan-gate";
import { FREE_TOOLS, PLANS, unitsFor } from "../src/plans";
import { CONFIRMATION_EVENT } from "../src/reports";
import { TOOL_SCOPES } from "../src/scopes";
import { companyUsageForOrg } from "../src/user-state-client";
import { confirmationOf } from "./confirm-helpers";
import { goodRow, insertImport, messageFor, progressOf } from "./import-helpers";
import { callTool, mcpRequest, type RpcResult, type ToolResult } from "./mcp-client";
import { fetchWorker, givePlan } from "./oauth";
import { withOwnerDb, withOwnerTenant } from "./owner-db";
import { paramsFor, waitForStage } from "./report-helpers";
import { setupTwoCompanies, type Company, type TwoCompanies } from "./tenancy/companies";

const WEBHOOK_SECRET = (env as unknown as { STRIPE_WEBHOOK_SECRET: string }).STRIPE_WEBHOOK_SECRET;
const rand = () => crypto.randomUUID().replace(/-/g, "").slice(0, 16);
const textOf = (res: RpcResult<ToolResult>) => res.result?.content.map((b) => b.text ?? "").join("\n") ?? "";

let c: TwoCompanies;
beforeAll(async () => {
  c = await setupTwoCompanies("Billing");
}, 120_000);

afterEach(() => {
  vi.restoreAllMocks();
});

/** Answers Stripe's API for checkout sessions; every other fetch goes through. Returns the calls seen. */
function mockStripe(): { calls: string[]; sessionId: string } {
  const sessionId = `cs_test_${rand()}`;
  const calls: string[] = [];
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://api.stripe.com/")) {
      calls.push(url);
      const body = { id: sessionId, object: "checkout.session", mode: "subscription", url: `https://checkout.stripe.com/c/pay/${sessionId}` };
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return realFetch(input, init);
  });
  return { calls, sessionId };
}

/** Moves a company's plan as the owner (no row change = Free) and refreshes its usage object, like a webhook would. */
async function setPlanForTest(org: string, plan: "free" | "team" | "business"): Promise<void> {
  await givePlan(org, plan);
  await companyUsageForOrg(org).setPlan(plan, 0);
}

async function planRow(c: Company): Promise<{ plan: string; plan_changed_at: Date; stripe_subscription_id: string | null } | undefined> {
  return withOwnerTenant(c.orgId, async (db) =>
    (
      await db.query<{ plan: string; plan_changed_at: Date; stripe_subscription_id: string | null }>(
        "SELECT plan, plan_changed_at, stripe_subscription_id FROM public.company_plans WHERE org_id = $1",
        [c.orgId],
      )
    ).rows[0],
  );
}

async function checkoutCount(org: string): Promise<number> {
  return withOwnerTenant(org, async (db) => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM public.checkout_sessions WHERE org_id = $1", [org])).rows[0]!.n);
}

async function eventCount(eventId: string): Promise<number> {
  return withOwnerDb(async (db) => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM public.stripe_events WHERE event_id = $1", [eventId])).rows[0]!.n);
}

/** A Stripe event body, as Stripe sends it (only the fields the server reads, plus the envelope). */
function eventBody(type: string, created: number, object: Record<string, unknown>, id = `evt_${rand()}`): string {
  return JSON.stringify({ id, object: "event", type, created, livemode: false, api_version: "2026-11-17", data: { object } });
}

/** POSTs a body to the webhook, signed with `secret` (the test secret unless given). */
async function postWebhook(body: string, opts: { secret?: string; signature?: string | null; sentBody?: string } = {}): Promise<Response> {
  const signature =
    opts.signature === undefined ? await Stripe.webhooks.generateTestHeaderStringAsync({ payload: body, secret: opts.secret ?? WEBHOOK_SECRET }) : opts.signature;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (signature !== null) headers["Stripe-Signature"] = signature;
  return fetchWorker("/stripe/webhook", { method: "POST", headers, body: opts.sentBody ?? body });
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

// State shared by BL-2 to BL-5 (one company's journey: Free -> Team -> Business).
let sessionId: string;
const subscriptionId = `sub_test_${rand()}`;
const customerId = `cus_test_${rand()}`;

describe("checkout", () => {
  it("BL-1. a member can't start a checkout: refused, no session recorded, Stripe never called", async () => {
    const l = c.lahore;
    await setPlanForTest(l.orgId, "free");
    const stripe = mockStripe();
    const before = await checkoutCount(l.orgId);
    // The member's token never got stockroom:admin (scopes follow the role at
    // consent), so the transport refuses before the tool runs: HTTP 403.
    const res = await callTool(l.member.conn.token, "upgrade_plan", { plan: "team" });
    expect(res.status).toBe(403);
    expect(res.result).toBeUndefined();
    expect(await checkoutCount(l.orgId)).toBe(before);
    expect(stripe.calls).toEqual([]);
  });

  it("BL-2. an admin's checkout is recorded for THEIR company: a link for a plain client, a URL elicitation for one that declared it", async () => {
    const l = c.lahore;
    const stripe = mockStripe();
    const before = await checkoutCount(l.orgId);
    const plain = await callTool(l.admin.conn.token, "upgrade_plan", { plan: "team" });
    expect(plain.result?.isError).toBeFalsy();
    expect(textOf(plain)).toContain(`https://checkout.stripe.com/c/pay/${stripe.sessionId}`);
    expect(stripe.calls).toHaveLength(1);
    expect(await checkoutCount(l.orgId)).toBe(before + 1);
    sessionId = stripe.sessionId;

    // A client that declared URL-mode elicitation gets the page as an elicitation, not as text for the model.
    vi.restoreAllMocks();
    const stripe2 = mockStripe();
    const elicited = await mcpRequest<ToolResult & { resultType?: string; inputRequests?: Record<string, { params?: { url?: string; mode?: string } }> }>(
      l.admin.conn.token,
      "tools/call",
      { name: "upgrade_plan", arguments: { plan: "team" } },
      "upgrade_plan",
      { elicitation: { form: {}, url: {} } },
    );
    expect(elicited.result?.resultType).toBe("input_required");
    expect(elicited.result?.inputRequests?.pay?.params?.url).toBe(`https://checkout.stripe.com/c/pay/${stripe2.sessionId}`);

    // Already on the plan asked for: no checkout.
    await setPlanForTest(c.karachi.orgId, "team");
    const same = await callTool(c.karachi.admin.conn.token, "upgrade_plan", { plan: "team" });
    expect(same.result?.isError).toBe(true);
    expect(textOf(same)).toMatch(/already on the Team plan/);
    await setPlanForTest(c.karachi.orgId, "business");
  });
});

describe("the webhook", () => {
  it("BL-3. metadata naming company B changes only company A, whose session it is", async () => {
    const l = c.lahore;
    const k = c.karachi;
    const kBefore = await planRow(k);
    const body = eventBody("checkout.session.completed", nowSeconds(), {
      id: sessionId,
      object: "checkout.session",
      mode: "subscription",
      payment_status: "paid",
      customer: customerId,
      subscription: subscriptionId,
      // An attacker-controlled hint: ignored.
      client_reference_id: k.orgId,
      metadata: { org_id: k.orgId, plan: "business" },
    });
    const res = await postWebhook(body);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ outcome: "applied" });

    const lAfter = await planRow(l);
    expect(lAfter).toMatchObject({ plan: "team", stripe_subscription_id: subscriptionId });
    expect(await planRow(k)).toEqual(kBefore);

    // The usage object was told at once: get_my_plan shows Team.
    const shown = await callTool(l.member.conn.token, "get_my_plan");
    expect(shown.result?.structuredContent).toMatchObject({ plan: "team", limit: PLANS.team.monthlyUnits });
  });

  it("BL-4. the same event delivered twice is applied once", async () => {
    const l = c.lahore;
    const id = `evt_${rand()}`;
    const body = eventBody(
      "customer.subscription.updated",
      nowSeconds() + 60,
      { id: subscriptionId, object: "subscription", status: "active", customer: customerId, items: { data: [{ price: { id: "price_test_business" } }] } },
      id,
    );
    const first = await postWebhook(body);
    expect(await first.json()).toMatchObject({ outcome: "applied" });
    const changedAt = (await planRow(l))!.plan_changed_at;
    const again = await postWebhook(body);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ outcome: "duplicate" });
    expect(await eventCount(id)).toBe(1);
    expect(await planRow(l)).toMatchObject({ plan: "business", plan_changed_at: changedAt });
  });

  it("BL-5. an older event arriving after a newer one changes nothing", async () => {
    const l = c.lahore;
    // Created BEFORE BL-4's update (now + 60), delivered after it.
    const stale = eventBody("customer.subscription.deleted", nowSeconds() + 30, {
      id: subscriptionId,
      object: "subscription",
      status: "canceled",
      customer: customerId,
    });
    const res = await postWebhook(stale);
    expect(await res.json()).toMatchObject({ outcome: "older" });
    expect((await planRow(l))!.plan).toBe("business");
    const shown = await callTool(l.member.conn.token, "get_my_plan");
    expect(shown.result?.structuredContent).toMatchObject({ plan: "business" });
  });

  it("BL-6. a bad, missing or tampered signature is a 400 and writes nothing; an unknown session changes nothing", async () => {
    const l = c.lahore;
    const before = await planRow(l);
    const id = `evt_${rand()}`;
    const body = eventBody("customer.subscription.deleted", nowSeconds() + 600, { id: subscriptionId, object: "subscription", status: "canceled" }, id);

    expect((await postWebhook(body, { secret: "whsec_not_the_real_secret_0123456789" })).status).toBe(400);
    expect((await postWebhook(body, { signature: null })).status).toBe(400);
    expect((await postWebhook(body, { signature: "t=1,v1=deadbeef" })).status).toBe(400);
    // Signed, then one byte of the body changed on the way.
    expect((await postWebhook(body, { sentBody: body.replace("canceled", "cancelled") })).status).toBe(400);
    expect(await eventCount(id)).toBe(0);
    expect(await planRow(l)).toEqual(before);

    // Signed correctly, but a session this server never opened: acknowledged, ignored.
    const unknown = eventBody("checkout.session.completed", nowSeconds(), {
      id: `cs_test_${rand()}`,
      object: "checkout.session",
      mode: "subscription",
      payment_status: "paid",
      client_reference_id: l.orgId,
      metadata: { org_id: l.orgId },
    });
    const res = await postWebhook(unknown);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ outcome: "ignored" });
    expect(await planRow(l)).toEqual(before);
  });
});

describe("the monthly limit", () => {
  it("BL-7. 20 simultaneous calls with 5 units left: exactly 5 run, 15 are refused, and the plan can still be read", async () => {
    const k = c.karachi;
    await setPlanForTest(k.orgId, "free");
    await companyUsageForOrg(k.orgId).setUsedForTest(PLANS.free.monthlyUnits - 5);
    const results = await Promise.all(Array.from({ length: 20 }, () => callTool(k.member.conn.token, "list_my_companies")));
    const refused = results.filter((r) => r.result?.isError && /Monthly limit reached/.test(textOf(r)));
    const ran = results.filter((r) => !r.result?.isError);
    expect(ran).toHaveLength(5);
    expect(refused).toHaveLength(15);
    expect(textOf(refused[0]!)).toMatch(/upgrade_plan/);
    expect(textOf(refused[0]!)).toMatch(/\/plans/);

    // get_my_plan costs nothing, so a company at its limit can still see why.
    const shown = await callTool(k.member.conn.token, "get_my_plan");
    expect(shown.result?.structuredContent).toMatchObject({ plan: "free", used: PLANS.free.monthlyUnits, remaining: 0 });
  });

  it("BL-8. one company's usage never counts against another's", async () => {
    const shown = await callTool(c.lahore.member.conn.token, "get_my_plan");
    const used = (shown.result?.structuredContent as { used: number }).used;
    expect(used).toBeLessThan(50);
    const res = await callTool(c.lahore.member.conn.token, "list_my_companies");
    expect(res.result?.isError).toBeFalsy();
    await setPlanForTest(c.karachi.orgId, "business");
    await companyUsageForOrg(c.karachi.orgId).setUsedForTest(0);
  });
});

describe("cancellation stops background work", () => {
  it("BL-9. a queued import and a report waiting for confirmation stop at their next check, with a reason", async () => {
    const l = c.lahore;
    const admin = l.admin.user.userId;

    // A report over 12 months, waiting for the user's confirmation.
    const runId = crypto.randomUUID();
    await env.SALES_REPORT.create({ id: runId, params: paramsFor(l.orgId, admin, { from: "2025-01", to: "2026-12", preconfirmed: false }) });
    await waitForStage(l, runId, ["awaiting_confirmation"]);
    // A queued import, not yet delivered.
    const importId = await insertImport(l, admin, 1);

    // Stripe cancels the subscription (newer than every event before).
    const cancel = eventBody("customer.subscription.deleted", nowSeconds() + 3600, {
      id: subscriptionId,
      object: "subscription",
      status: "canceled",
      customer: customerId,
    });
    expect(await (await postWebhook(cancel)).json()).toMatchObject({ outcome: "applied" });
    expect((await planRow(l))!.plan).toBe("free");

    // The import's batch arrives: refused, nothing written.
    expect(await handleImportMessage(messageFor(l.orgId, admin, importId, [goodRow(l, 1)]), env.AUTH_DB, false)).toBe("ack");
    const progress = await progressOf(l, importId);
    expect(progress.done).toBe(0);
    expect(progress.refused_reason).toContain(NO_BACKGROUND_REASON);

    // The user confirms the report: it stops at its next step instead of reading.
    await (await env.SALES_REPORT.get(runId)).sendEvent({ type: CONFIRMATION_EVENT, payload: { orgId: l.orgId, userId: admin, accept: true } });
    const row = await waitForStage(l, runId, ["refused", "cancelled"]);
    expect(row.stage).toBe("refused");
    expect(row.refused_reason).toContain(NO_BACKGROUND_REASON);
  }, 120_000);
});

describe("plans and units", () => {
  it("BL-10. every tool has a price in units; get_my_plan and upgrade_plan are free", () => {
    for (const tool of Object.keys(TOOL_SCOPES)) {
      const units = unitsFor(tool, {});
      if ((FREE_TOOLS as readonly string[]).includes(tool)) expect(units, tool).toBe(0);
      else expect(units, tool).toBeGreaterThanOrEqual(1);
    }
    // A 250-row import is 3 blocks of 100 rows, 5 units each.
    const csv = ["customer_email,order_date,product,quantity", ...Array.from({ length: 250 }, () => "a@b.example,2026-11-02,Rice,1")].join("\n");
    expect(unitsFor("bulk_import_orders", { csv })).toBe(15);
    expect(unitsFor("start_sales_report", { year: 2026 })).toBe(120);
    expect(unitsFor("generate_sales_report", { from_month: "2026-01", to_month: "2026-03" })).toBe(30);
  });

  it("BL-11. Free has no imports or reports: refused with the plans link, and the units are given back", async () => {
    const l = c.lahore; // Free since BL-9's cancellation
    const before = (await companyUsageForOrg(l.orgId).status()).used;
    const res = await callTool(l.admin.conn.token, "start_sales_report", { year: 2026 });
    expect(res.result?.isError).toBe(true);
    expect(textOf(res)).toMatch(/doesn't include/);
    expect(textOf(res)).toMatch(/\/plans/);
    expect((await companyUsageForOrg(l.orgId).status()).used).toBe(before);
  });

  it("BL-12. a report that uses 2% or more of the month's units asks first, and asking costs nothing", async () => {
    const k = c.karachi;
    await setPlanForTest(k.orgId, "team"); // 120 of 5,000 units is 2.4%
    const before = (await companyUsageForOrg(k.orgId).status()).used;
    const res = await callTool(k.admin.conn.token, "start_sales_report", { year: 2026 });
    const asked = confirmationOf(res);
    expect(asked?.expect).toBe("SPEND");
    expect(textOf(res)).toMatch(/use 120 of your company's 5,000 monthly units \(2\.4%\)/);
    expect((await companyUsageForOrg(k.orgId).status()).used).toBe(before);

    // On Business (25,000) the same report is 0.48%: no question.
    await setPlanForTest(k.orgId, "business");
    expect(unitsFor("start_sales_report", { year: 2026 }) / PLANS.business.monthlyUnits).toBeLessThan(0.02);
  });
});
