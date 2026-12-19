/**
 * Step 15: webhook safety, signing and at-most-once delivery (README prompt 4).
 *
 *   W-1 the URL check refuses http, private, loopback, link-local, CGNAT,
 *       metadata, IPv6 local and mapped addresses, local names, credentials
 *       and other ports; it accepts a normal public https URL
 *   W-2 a public-looking NAME that resolves to a private address is refused,
 *       and a failed lookup fails closed
 *   W-3 whsec_ secrets: 24 to 64 bytes of base64 only
 *   W-4 the signature is the Standard Webhooks v1 HMAC, which a receiver can
 *       recompute from the secret, the message id, the timestamp and the body
 *   W-5 responses: 2xx accepted, 410/413 and redirects refused for good, others retried
 *   W-6 in the UserState object: delivered once; the same event again is a
 *       duplicate and sends NOTHING; a 410 is recorded and not retried; a 500
 *       is retried and then delivered once
 *   W-7 an expired subscription and one whose URL became unsafe are removed,
 *       and nothing is sent
 *   W-8 the TEST_WEBHOOK_HOSTS seam is in vitest.config.ts only, never in the
 *       deployed configuration
 */
import { exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { EventOccurrence } from "../src/events";
import type { CallContext, TenantContext } from "../src/identity";
import { tenantObjectName } from "../src/tenant";
import type { UserState } from "../src/user-state";
import { userStateFor } from "../src/user-state-client";
import {
  checkWebhookUrl,
  checkWebhookUrlShape,
  classifyResponse,
  signWebhook,
  webhookHeaders,
  webhookSecretKey,
  type Sender,
} from "../src/webhook";

const SECRET = `whsec_${btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i + 1)))}`;
const publicResolver = async () => ["93.184.215.14"];

function ctxFor(orgId: string, userId: string): CallContext {
  const identity: TenantContext = { orgId, userId, role: "member", tier: "shared", database: "HYPERDRIVE", requestId: crypto.randomUUID() };
  return { http: { authInfo: { token: "test", clientId: "test", scopes: [], extra: { identity } } } };
}
const fresh = (label: string) => `${label}-${crypto.randomUUID()}`;

function occurrence(name: EventOccurrence["name"] = "order.created"): EventOccurrence {
  return {
    eventId: crypto.randomUUID(),
    name,
    timestamp: new Date().toISOString(),
    data: { order_number: "SO-2026-0001", order_date: "2026-12-17", total: 100, currency: "PKR", customer: "«Test Shop»" },
    cursor: "cX",
  };
}

/** A Sender that records every POST and answers with the next status in `statuses`. */
function recorder(statuses: number[]): { send: Sender; calls: Array<{ url: string; headers: Record<string, string>; body: string }> } {
  const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  return {
    calls,
    send: async (url, init) => {
      calls.push({ url, ...init });
      return { status: statuses[Math.min(calls.length - 1, statuses.length - 1)]!, text: async () => "" };
    },
  };
}

describe("webhook URL check", () => {
  it("W-1. refuses unsafe URLs and accepts a public https one", () => {
    const refused = [
      "http://hooks.example.com/x",
      "https://127.0.0.1/x",
      "https://10.1.2.3/x",
      "https://172.20.0.1/x",
      "https://192.168.1.10/x",
      "https://169.254.169.254/latest/meta-data",
      "https://100.64.0.1/x",
      "https://0.0.0.0/x",
      "https://[::1]/x",
      "https://[fd00::1]/x",
      "https://[fe80::1]/x",
      "https://[::ffff:10.0.0.1]/x",
      "https://localhost/x",
      "https://printer.local/x",
      "https://db.internal/x",
      "https://user:pw@hooks.acme-shop.com/x",
      "https://hooks.acme-shop.com:8443/x",
      "https://2130706433/x", // 127.0.0.1 as one decimal number
      "not a url",
    ];
    for (const url of refused) expect(checkWebhookUrlShape(url).ok, url).toBe(false);
    expect(checkWebhookUrlShape("https://hooks.acme-shop.com/stockroom").ok).toBe(true);
    expect(checkWebhookUrlShape("https://93.184.215.14/hook").ok).toBe(true);
  });

  it("W-2. a name that resolves to a private address is refused; a failed lookup fails closed", async () => {
    expect((await checkWebhookUrl("https://hooks.acme-shop.com/x", async () => ["10.0.0.5"])).ok).toBe(false);
    expect((await checkWebhookUrl("https://hooks.acme-shop.com/x", async () => ["93.184.215.14", "fd00::2"])).ok).toBe(false);
    expect((await checkWebhookUrl("https://hooks.acme-shop.com/x", async () => []))).toEqual({ ok: false, reason: "the webhook host name has no address" });
    expect(
      (
        await checkWebhookUrl("https://hooks.acme-shop.com/x", async () => {
          throw new Error("dns down");
        })
      ).ok,
    ).toBe(false);
    expect((await checkWebhookUrl("https://hooks.acme-shop.com/x", publicResolver)).ok).toBe(true);
  });

  it("W-3. whsec_ secrets must be base64 of 24 to 64 bytes", () => {
    expect(webhookSecretKey(SECRET)?.length).toBe(32);
    expect(webhookSecretKey("whsec_" + btoa("x".repeat(23)))).toBeUndefined();
    expect(webhookSecretKey("whsec_" + btoa("x".repeat(65)))).toBeUndefined();
    expect(webhookSecretKey("secret-without-prefix")).toBeUndefined();
    expect(webhookSecretKey("whsec_not base64!")).toBeUndefined();
  });

  it("W-4. the v1 signature is an HMAC-SHA256 a receiver can recompute", async () => {
    const body = JSON.stringify(occurrence());
    const headers = await webhookHeaders(SECRET, "sub_1", "msg_1", body, 1_766_000_000_000);
    expect(headers["webhook-id"]).toBe("msg_1");
    expect(headers["webhook-timestamp"]).toBe("1766000000");
    expect(headers["x-mcp-subscription-id"]).toBe("sub_1");

    // The receiver's side, written independently of src/webhook.ts.
    const key = await crypto.subtle.importKey("raw", webhookSecretKey(SECRET)!, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const mac = Uint8Array.from(atob(headers["webhook-signature"]!.slice(3)), (c) => c.charCodeAt(0));
    const signed = new TextEncoder().encode(`msg_1.1766000000.${body}`);
    expect(await crypto.subtle.verify("HMAC", key, mac, signed)).toBe(true);
    // A changed body no longer verifies.
    expect(await crypto.subtle.verify("HMAC", key, mac, new TextEncoder().encode(`msg_1.1766000000.${body} `))).toBe(false);
    await expect(signWebhook("whsec_short", "m", 1, "b")).rejects.toThrow();
  });

  it("W-5. responses: 2xx accepted, 410/413/redirects refused for good, the rest retried", () => {
    expect([200, 202, 204].map(classifyResponse)).toEqual(["accepted", "accepted", "accepted"]);
    expect([410, 413, 301, 302, 307].map(classifyResponse)).toEqual(["rejected", "rejected", "rejected", "rejected", "rejected"]);
    expect([400, 401, 429, 500, 503].map(classifyResponse)).toEqual(["retry", "retry", "retry", "retry", "retry"]);
  });
});

describe("delivery in the UserState object", () => {
  it("W-6. delivered once; a duplicate sends nothing; 410 is final; 500 is retried then delivered once", async () => {
    const stub = userStateFor(ctxFor(fresh("org"), fresh("subscriber")));
    await stub.putSubscription({ id: "sub_a", name: "order.created", url: "https://hooks.acme-shop.com/a", secret: SECRET, refresh_before: null });

    const okCalls = await runInDurableObject(stub, async (instance: UserState) => {
      const r = recorder([200]);
      instance.send = r.send;
      instance.resolve = publicResolver;
      const event = occurrence();
      const first = await instance.deliverEvent("sub_a", event);
      const again = await instance.deliverEvent("sub_a", event);
      return { first, again, calls: r.calls, eventId: event.eventId };
    });
    expect(okCalls.first).toBe("delivered");
    expect(okCalls.again).toBe("duplicate");
    expect(okCalls.calls).toHaveLength(1); // the duplicate sent NOTHING
    const sent = JSON.parse(okCalls.calls[0]!.body) as EventOccurrence;
    expect(sent.eventId).toBe(okCalls.eventId);
    expect(okCalls.calls[0]!.headers["webhook-id"]).not.toContain(okCalls.eventId); // the message id is not derived from the event id

    const gone = await runInDurableObject(stub, async (instance: UserState) => {
      const r = recorder([410]);
      instance.send = r.send;
      instance.resolve = publicResolver;
      const event = occurrence();
      return { first: await instance.deliverEvent("sub_a", event), again: await instance.deliverEvent("sub_a", event), calls: r.calls.length };
    });
    expect(gone).toEqual({ first: "rejected", again: "duplicate", calls: 1 });

    const flaky = await runInDurableObject(stub, async (instance: UserState) => {
      const r = recorder([500, 200]);
      instance.send = r.send;
      instance.resolve = publicResolver;
      const event = occurrence();
      const results = [await instance.deliverEvent("sub_a", event), await instance.deliverEvent("sub_a", event), await instance.deliverEvent("sub_a", event)];
      return { results, calls: r.calls.length };
    });
    expect(flaky).toEqual({ results: ["retry", "delivered", "duplicate"], calls: 2 });

    // An event of another name never goes to this subscription.
    expect(await stub.deliverEvent("sub_a", occurrence("sales.threshold_reached"))).toBe("gone");
  });

  it("W-7. an expired subscription, and one whose URL now resolves privately, are removed and get nothing", async () => {
    const stub = userStateFor(ctxFor(fresh("org"), fresh("subscriber")));
    const now = Date.now();
    await stub.putSubscription({ id: "sub_old", name: "order.created", url: "https://hooks.acme-shop.com/old", secret: SECRET, refresh_before: now - 1 });
    await stub.putSubscription({ id: "sub_dns", name: "order.created", url: "https://hooks.acme-shop.com/dns", secret: SECRET, refresh_before: null });

    const result = await runInDurableObject(stub, async (instance: UserState) => {
      const r = recorder([200]);
      instance.send = r.send;
      instance.resolve = async () => ["192.168.0.7"]; // DNS changed since subscribe (rebinding)
      return { old: await instance.deliverEvent("sub_old", occurrence()), dns: await instance.deliverEvent("sub_dns", occurrence()), calls: r.calls.length };
    });
    expect(result).toEqual({ old: "gone", dns: "gone", calls: 0 });
    expect(await stub.listSubscriptions()).toEqual([]);
  });

  it("W-8. the test-only webhook seam is never in the deployed configuration", () => {
    const workerConfig = Object.values(import.meta.glob<string>("../cloudflare.config.ts", { query: "?raw", import: "default", eager: true }))[0]!;
    const vitestConfig = Object.values(import.meta.glob<string>("../vitest.config.ts", { query: "?raw", import: "default", eager: true }))[0]!;
    expect(workerConfig).not.toMatch(/\bTEST_WEBHOOK_HOSTS\b/);
    expect(vitestConfig).toMatch(/\bTEST_WEBHOOK_HOSTS\b/);
    // And the object's name still comes only from the verified company and user.
    const ctx = ctxFor("org-x", "user-y");
    expect(tenantObjectName(ctx)).toBe("org:org-x:user:user-y");
    expect(exports.UserState.idFromName(tenantObjectName(ctx)).equals(exports.UserState.idFromName("org:org-x:user:user-z"))).toBe(false);
  });
});
