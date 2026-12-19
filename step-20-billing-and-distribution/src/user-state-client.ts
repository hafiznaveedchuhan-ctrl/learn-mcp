import { exports } from "cloudflare:workers";
import { ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import { requireIdentity, type CallContext } from "./identity";
import { tenantLog, tenantObjectName } from "./tenant";
import { WRITE_LIMIT, WRITE_WINDOW_MS } from "./user-state";

/**
 * Step 11: the ONE way the tools reach a user's UserState Durable Object.
 *
 * The object's name is tenantObjectName(ctx) = "org:<orgId>:user:<userId>",
 * read from the verified token through requireIdentity (src/tenant.ts). No tool
 * input ever goes into it, so a model can't reach another user's draft or
 * counter, and the same user in two companies has two separate objects.
 *
 * The class is reached through this Worker's own exports (cloudflare.config.ts
 * `exports.UserState`), not a separate binding: under cf, a Worker reaches its
 * own Durable Object classes that way.
 */
export function userStateFor(ctx: CallContext) {
  const namespace = exports.UserState;
  return namespace.get(namespace.idFromName(tenantObjectName(ctx)));
}

/**
 * Step 20: the ONE way to reach a company's CompanyUsage Durable Object (its
 * plan cache and monthly meter, src/company-usage.ts). Named "org:<orgId>":
 *   - companyUsageFor(ctx): the company from the verified token (the plan gate
 *     in audited(), get_my_plan, the background-work checks);
 *   - companyUsageForOrg(orgId): only for the Stripe webhook, which has no
 *     signed-in user. Its orgId comes from the company's own stored Checkout
 *     or subscription record in Neon (src/billing.ts), never from the event's
 *     metadata or any tool input.
 * The per-user name "org:<orgId>:user:<userId>" can never equal "org:<orgId>",
 * so a user's object and the company's are always different objects.
 */
export function companyUsageFor(ctx: CallContext) {
  return companyUsageForOrg(requireIdentity(ctx).orgId);
}

export function companyUsageForOrg(orgId: string) {
  // Same shape rule as tenantKey: a company id never contains ":", so no name
  // can pretend to be another company's or a user's object.
  if (orgId.length === 0 || orgId.includes(":")) throw new Error("Invalid company id for a Durable Object name");
  const namespace = exports.CompanyUsage;
  return namespace.get(namespace.idFromName(`org:${orgId}`));
}

/**
 * The per-user rate limit, checked FIRST in every write tool (src/server.ts).
 * Returns undefined when the call may go ahead, or the text of a recoverable
 * error: how long to wait, and that retrying sooner won't work.
 *
 * Fails closed: if the object can't be reached, the write is refused (nothing
 * is changed) rather than let through unchecked.
 */
export async function writeLimitError(ctx: CallContext, tool: string): Promise<string | undefined> {
  let slot;
  try {
    slot = await userStateFor(ctx).takeWriteSlot();
  } catch {
    tenantLog(ctx, `${tool} write-limit check failed`);
    return `${tool} could not check your write limit right now, so nothing was changed. Try again in a moment.`;
  }
  if (slot.ok) return undefined;
  const seconds = Math.ceil(slot.retryAfterMs / 1000);
  const at = new Date(Date.now() + slot.retryAfterMs).toISOString().slice(11, 19);
  return (
    `Rate limit reached: at most ${WRITE_LIMIT} write calls per user per ${WRITE_WINDOW_MS / 1000} seconds. ` +
    `Try again in ${seconds} second(s), after ${at} UTC. Calling sooner will be refused again. ${tool} changed nothing.`
  );
}

/**
 * Step 16 (SECURITY.md R11): the same per-user write limit for the protocol
 * methods that change something (tasks/update, tasks/cancel, events/subscribe,
 * events/unsubscribe). They are not tools, so a refusal is a JSON-RPC error
 * (-32600, there is no rate-limit code) with the same text, and nothing changes.
 */
export async function requireWriteSlot(ctx: CallContext, method: string): Promise<void> {
  const limited = await writeLimitError(ctx, method);
  if (limited) throw new ProtocolError(ProtocolErrorCode.InvalidRequest, limited);
}
