/**
 * Step 20: the plan check on EVERY tool call (book lessons 17.9 and 20.15:
 * "on every call, after the token check"), wired once in audited()
 * (src/audit.ts), so no tool can forget it and widget calls go through it too.
 *
 *   1. What the call costs, in units (src/plans.ts unitsFor).
 *   2. Take those units from the company's CompanyUsage object ("org:<orgId>",
 *      src/company-usage.ts). It runs one request at a time, so simultaneous
 *      calls can't overspend. If it has no fresh plan, read the plan from Neon
 *      (public.company_plans; no row = Free) and try once more.
 *   3. Background work (imports, reports) needs a plan that includes it.
 *   4. Refuse with a clear, recoverable tool error (not an HTTP 403), so the
 *      model can tell the person what happened and what to do. With UPSELL
 *      "on" it names upgrade_plan and the plans page; "off" (a ChatGPT
 *      directory build) it only says when usage starts again.
 *
 * Fails CLOSED: if the meter or the plan can't be read, the call is refused and
 * nothing runs. A refused call, or one only asking for confirmation, gives its
 * units back (audited() calls refund()).
 */
import { env } from "cloudflare:workers";
import type { ServerContext } from "@modelcontextprotocol/server";
import { requireConfirmation, type ConfirmOutcome, type Era } from "./confirm";
import type { CallContext } from "./identity";
import { BACKGROUND_TOOLS, CONFIRM_SHARE, PLANS, nextReset, planIdSchema, unitsFor, type PlanId } from "./plans";
import { QUERIES } from "./queries";
import { forBilling, tenantLog } from "./tenant";
import { companyUsageFor } from "./user-state-client";

type ToolErrorResult = { isError: true; content: Array<{ type: "text"; text: string }> };
export type GateResult = { ok: true; charged: number; month: string } | { ok: false; result: ToolErrorResult };

const refusal = (text: string): GateResult => ({ ok: false, result: { isError: true, content: [{ type: "text", text }] } });

/** Whether answers may name the upgrade path (UPSELL binding, "on" unless set to "off"). */
export function upsellOn(): boolean {
  return (env as unknown as { UPSELL?: string }).UPSELL !== "off";
}

/** The public plans page on this server (src/pages.ts), outside the chat. */
export function plansPageUrl(): string {
  const origin = (env as unknown as { BETTER_AUTH_URL?: string }).BETTER_AUTH_URL ?? "";
  return `${origin.replace(/\/$/, "")}/plans`;
}

/** The company's plan as Neon records it (no row = Free), with the time of its last change. */
export async function storedPlan(ctx: CallContext): Promise<{ plan: PlanId; changedAt: number }> {
  const rows = await forBilling(ctx, (db) =>
    db.query<{ plan: string; plan_changed_at: Date | string }>(QUERIES.planRead, [db.orgId]),
  );
  const row = rows[0];
  if (!row) return { plan: "free", changedAt: 0 };
  return { plan: planIdSchema.parse(row.plan), changedAt: new Date(row.plan_changed_at).getTime() };
}

/** "An owner or admin can upgrade ..." or, with UPSELL off, nothing. */
function upgradeHint(plan: PlanId): string {
  if (!upsellOn() || plan === "business") return "";
  return ` A company owner or admin can upgrade with the upgrade_plan tool, or see the plans at ${plansPageUrl()}.`;
}

export async function planGate(ctx: CallContext, tool: string, args: Record<string, unknown> | undefined): Promise<GateResult> {
  const units = unitsFor(tool, args);
  if (units === 0) return { ok: true, charged: 0, month: "" };
  const usage = companyUsageFor(ctx);

  let reservation;
  try {
    reservation = await usage.reserve(units);
    if (!reservation.ok && reservation.reason === "no_plan") {
      const { plan, changedAt } = await storedPlan(ctx);
      await usage.setPlan(plan, changedAt);
      reservation = await usage.reserve(units);
    }
  } catch {
    tenantLog(ctx, `${tool} plan check failed`);
    return refusal(`${tool} could not check your company's plan right now, so nothing was done. Try again in a moment.`);
  }

  if (!reservation.ok) {
    if (reservation.reason === "no_plan") {
      tenantLog(ctx, `${tool} plan check failed: no plan after reload`);
      return refusal(`${tool} could not check your company's plan right now, so nothing was done. Try again in a moment.`);
    }
    const { plan, used, limit } = reservation;
    const resets = nextReset().slice(0, 10);
    return refusal(
      `Monthly limit reached: your company has used ${used} of ${limit} units on the ${PLANS[plan].name} plan this month, ` +
        `and ${tool} needs ${units}. Nothing was done. Usage starts again on ${resets} (UTC).` +
        upgradeHint(plan) +
        " Calling again before then will be refused the same way.",
    );
  }

  if (BACKGROUND_TOOLS.has(tool) && !PLANS[reservation.plan].backgroundWork) {
    await usage.release(units, reservation.month).catch(() => {});
    return refusal(
      `${tool} is background work (imports and sales reports), which the ${PLANS[reservation.plan].name} plan doesn't include. ` +
        "Nothing was done." +
        (upsellOn() ? ` A company owner or admin can upgrade with the upgrade_plan tool, or see the plans at ${plansPageUrl()}.` : ""),
    );
  }

  return { ok: true, charged: units, month: reservation.month };
}

/** Gives a call's units back (it was refused, or only asked for confirmation). Never throws. */
export async function refund(ctx: CallContext, charged: number, month: string): Promise<void> {
  if (charged <= 0) return;
  try {
    await companyUsageFor(ctx).release(charged, month);
  } catch {
    tenantLog(ctx, "usage refund failed");
  }
}

/**
 * Step 20: a costly call asks first (README instruction 4). When one call uses
 * CONFIRM_SHARE (2%) or more of the company's monthly units, the person types
 * SPEND before it runs, through the step 16 confirmation (a form where the
 * client supports elicitation, otherwise the two-call fallback). The units the
 * first call reserved are given back by audited(), because it only asked.
 */
export async function usageConfirmation(
  ctx: ServerContext,
  era: Era,
  tool: string,
  args: Record<string, unknown>,
): Promise<ConfirmOutcome> {
  const units = unitsFor(tool, args);
  let plan: PlanId;
  try {
    plan = (await companyUsageFor(ctx as CallContext).status()).plan ?? (await storedPlan(ctx as CallContext)).plan;
  } catch {
    return {
      ok: false,
      result: { isError: true, content: [{ type: "text", text: `${tool} could not check your company's plan right now, so nothing was started. Try again in a moment.` }] },
    };
  }
  const limit = PLANS[plan].monthlyUnits;
  if (units < limit * CONFIRM_SHARE) return { ok: true };
  const percent = Math.round((units / limit) * 1000) / 10;
  return requireConfirmation(ctx, era, {
    tool,
    args,
    consequence: `use ${units} of your company's ${limit.toLocaleString("en-US")} monthly units (${percent}%) on the ${PLANS[plan].name} plan`,
    expect: "SPEND",
    label: "SPEND",
  });
}

/** The reason recorded when background work stops because the plan changed. */
export const NO_BACKGROUND_REASON = "the company's plan no longer includes imports and sales reports";

/**
 * For background work (import consumer, report Workflow): does the company's
 * plan, read from Neon RIGHT NOW, still include it? A cancellation moves the
 * company to Free, so queued work stops at its next run-time check instead of
 * finishing on a plan the company no longer has (README instruction 5).
 */
export async function planAllowsBackgroundWork(ctx: CallContext): Promise<boolean> {
  const { plan } = await storedPlan(ctx);
  return PLANS[plan].backgroundWork;
}

