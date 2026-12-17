/**
 * Step 11: the UserState Durable Object on its own (README prompts 3, 5, 6, 7).
 *
 *   U-1 the name comes from company + user: the SAME user id in two companies
 *       gives two different objects, and a draft in one is not in the other
 *   U-2 truly simultaneous calls: 25 at once get exactly 20 write slots
 *   U-3 the window slides: a minute later the user may write again
 *   U-4 the alarm clears a draft untouched for 24 hours, and keeps a fresh one
 */
import { exports } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { CallContext, TenantContext } from "../src/identity";
import { tenantObjectName } from "../src/tenant";
import { DRAFT_TTL_MS, WRITE_LIMIT, WRITE_WINDOW_MS, type UserState } from "../src/user-state";
import { userStateFor } from "../src/user-state-client";

/** A tool-call context, the shape requireIdentity() reads (as in tenant-context.test.ts). */
function ctxFor(orgId: string, userId: string): CallContext {
  const identity: TenantContext = { orgId, userId, role: "member", tier: "shared", database: "HYPERDRIVE", requestId: crypto.randomUUID() };
  return { http: { authInfo: { token: "test", clientId: "test", scopes: [], extra: { identity } } } };
}

/** A fresh, unique user per test, so no two tests share an object (README practice question 10). */
const fresh = (label: string) => `${label}-${crypto.randomUUID()}`;

describe("UserState", () => {
  it("U-1. the same user id in two companies never shares an object", async () => {
    const userId = fresh("same-user");
    const inA = ctxFor(fresh("org-a"), userId);
    const inB = ctxFor(fresh("org-b"), userId);

    expect(tenantObjectName(inA)).not.toBe(tenantObjectName(inB));
    const idA = exports.UserState.idFromName(tenantObjectName(inA));
    const idB = exports.UserState.idFromName(tenantObjectName(inB));
    expect(idA.equals(idB)).toBe(false);

    const added = await userStateFor(inA).addLine("Tea", 3, "buyer@shop.example");
    expect(added.ok).toBe(true);
    expect((await userStateFor(inA).getDraft())?.lines).toEqual([{ product: "Tea", quantity: 3 }]);
    expect(await userStateFor(inB).getDraft()).toBeNull();
    // And B's rate counter is its own: A's call above used none of B's slots.
    expect(await userStateFor(inB).takeWriteSlot()).toEqual({ ok: true, remaining: WRITE_LIMIT - 1 });
  });

  it("U-2. 25 truly simultaneous calls get exactly 20 slots; the rest are told when to retry", async () => {
    const stub = userStateFor(ctxFor(fresh("org"), fresh("burst")));
    const now = Date.now();
    const results = await Promise.all(Array.from({ length: 25 }, () => stub.takeWriteSlot(now)));
    expect(results.filter((r) => r.ok)).toHaveLength(WRITE_LIMIT);
    const refused = results.filter((r) => !r.ok);
    expect(refused).toHaveLength(25 - WRITE_LIMIT);
    for (const r of refused) {
      if (r.ok) continue;
      expect(r.retryAfterMs).toBeGreaterThan(0);
      expect(r.retryAfterMs).toBeLessThanOrEqual(WRITE_WINDOW_MS);
    }
  });

  it("U-3. the window slides: refused now, allowed again once the oldest call is a minute old", async () => {
    const stub = userStateFor(ctxFor(fresh("org"), fresh("slide")));
    const t0 = Date.now();
    for (let i = 0; i < WRITE_LIMIT; i++) expect((await stub.takeWriteSlot(t0 + i)).ok).toBe(true);
    const refused = await stub.takeWriteSlot(t0 + 30_000);
    expect(refused).toEqual({ ok: false, retryAfterMs: WRITE_WINDOW_MS - 30_000 });
    // One millisecond after the first call leaves the window, one slot is free again.
    expect((await stub.takeWriteSlot(t0 + WRITE_WINDOW_MS + 1)).ok).toBe(true);
    expect((await stub.takeWriteSlot(t0 + WRITE_WINDOW_MS + 1)).ok).toBe(true);
  });

  it("U-4. the alarm clears a draft untouched for 24 hours, and keeps (and re-arms) a fresh one", async () => {
    // A stale draft: last touched 25 hours ago.
    const stale = userStateFor(ctxFor(fresh("org"), fresh("stale")));
    expect((await stale.addLine("Rice", 2, "buyer@shop.example", Date.now() - DRAFT_TTL_MS - 3_600_000)).ok).toBe(true);
    expect(await runDurableObjectAlarm(stale)).toBe(true);
    expect(await stale.getDraft()).toBeNull();

    // A fresh draft: the alarm runs early (as if it fired), finds it touched, and sets a new alarm.
    const freshStub = userStateFor(ctxFor(fresh("org"), fresh("fresh")));
    expect((await freshStub.addLine("Rice", 2, "buyer@shop.example")).ok).toBe(true);
    expect(await runDurableObjectAlarm(freshStub)).toBe(true);
    expect((await freshStub.getDraft())?.lines).toEqual([{ product: "Rice", quantity: 2 }]);
    const next = await runInDurableObject(freshStub, (_instance: UserState, state) => state.storage.getAlarm());
    expect(next).not.toBeNull();
    expect(next!).toBeGreaterThan(Date.now() + DRAFT_TTL_MS - 60_000);
  });

  it("U-5. draft limits: quantities add up to at most 1000 per line, and at most 20 lines", async () => {
    const stub = userStateFor(ctxFor(fresh("org"), fresh("limits")));
    expect((await stub.addLine("Tea", 600)).ok).toBe(true);
    const over = await stub.addLine("tea", 500); // the same product, any case
    expect(over.ok).toBe(false);
    expect((await stub.getDraft())?.lines).toEqual([{ product: "Tea", quantity: 600 }]);
    for (let i = 2; i <= 20; i++) expect((await stub.addLine(`Item ${i}`, 1)).ok).toBe(true);
    expect((await stub.addLine("Item 21", 1)).ok).toBe(false);
    expect((await stub.getDraft())?.lines).toHaveLength(20);
  });
});
