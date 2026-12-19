/**
 * Step 20: the two billing tools.
 *
 *   get_my_plan   any member: the company's plan, this month's usage and when it
 *                 starts again, shown in the plan card widget. Costs no units, so
 *                 a company at its limit can always see why.
 *   upgrade_plan  owners and admins only: opens a Stripe Checkout page for the
 *                 signed-in company. A client that declared URL-mode elicitation
 *                 gets it as an elicitation (the host opens Stripe's page itself);
 *                 any other client gets a plain link to give the person. Costs no
 *                 units, so a company at its limit can still upgrade.
 *
 * Neither tool changes the plan. Only Stripe's signed webhook does
 * (src/billing.ts), after the person has paid on Stripe's own page.
 */
import { inputRequired, type McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { createCheckout } from "./billing";
import type { Era } from "./confirm";
import { requireIdentity, type CallContext } from "./identity";
import { plansPageUrl, storedPlan, upsellOn } from "./plan-gate";
import { PLANS, nextReset, paidPlanIdSchema, planIdSchema, usageMonth } from "./plans";
import { appToolScope, toolScope } from "./scopes";
import { clientSupportsUrlElicitation } from "./tasks";
import { tenantLog } from "./tenant";
import { companyUsageFor } from "./user-state-client";
import { PLAN_URI } from "./widgets";

const toolError = (text: string) => ({ isError: true, content: [{ type: "text" as const, text }] });

const planOutput = z.object({
  plan: planIdSchema,
  plan_name: z.string(),
  used: z.number().int(),
  limit: z.number().int(),
  remaining: z.number().int(),
  month: z.string(),
  resets_at: z.string(),
  background_work: z.boolean(),
  plans_url: z.string().nullable(),
});

/** The plan and usage of the signed-in user's company (CompanyUsage, with Neon as the source of truth). */
async function readPlan(ctx: CallContext): Promise<z.infer<typeof planOutput>> {
  const usage = companyUsageFor(ctx);
  let status = await usage.status();
  if (status.plan === null) {
    const { plan, changedAt } = await storedPlan(ctx);
    await usage.setPlan(plan, changedAt);
    status = await usage.status();
  }
  const plan = status.plan ?? "free";
  const limit = PLANS[plan].monthlyUnits;
  return {
    plan,
    plan_name: PLANS[plan].name,
    used: status.used,
    limit,
    remaining: Math.max(0, limit - status.used),
    month: status.month || usageMonth(),
    resets_at: nextReset(),
    background_work: PLANS[plan].backgroundWork,
    plans_url: upsellOn() ? plansPageUrl() : null,
  };
}

export function registerGetMyPlan(server: McpServer): void {
  registerAppTool(
    server,
    "get_my_plan",
    {
      ...appToolScope("get_my_plan"),
      title: "Show my company's plan",
      description:
        "Show the signed-in user's company's Stockroom plan as a card: plan name, units used this month and the " +
        "monthly limit, what is left, when usage starts again (the 1st of next month, UTC) and whether imports and " +
        "sales reports are included. Use when the user asks about their plan, usage or limits, or after a call was " +
        "refused for the monthly limit. Costs no units. It never takes payment: to upgrade, use upgrade_plan.",
      _meta: { ui: { resourceUri: PLAN_URI } },
      inputSchema: z.strictObject({}),
      outputSchema: planOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (_args, ctx) => {
      let result;
      try {
        result = await readPlan(ctx);
      } catch {
        tenantLog(ctx, "get_my_plan failed");
        return toolError("Your company's plan could not be read right now. Try again in a moment.");
      }
      const text =
        `${result.plan_name} plan: ${result.used} of ${result.limit} units used in ${result.month} ` +
        `(${result.remaining} left). Usage starts again on ${result.resets_at.slice(0, 10)} (UTC). ` +
        `Imports and sales reports: ${result.background_work ? "included" : "not included"}.`;
      return { content: [{ type: "text" as const, text }], structuredContent: result };
    },
  );
}

export function registerUpgradePlan(server: McpServer, era: Era): void {
  server.registerTool(
    "upgrade_plan",
    {
      scopeChallenge: toolScope("upgrade_plan"),
      title: "Upgrade my company's plan",
      description:
        "Open a Stripe Checkout page where a company owner or admin pays to move the signed-in user's company from " +
        "Free to the Team plan ($29 a month, 5,000 units, imports and sales reports) or the Business plan ($99 a " +
        "month, 25,000 units). Only for owners and admins. Payment happens on Stripe's own page, never in the chat: " +
        "never ask the user for card details. The plan changes only after Stripe confirms the payment; then " +
        "get_my_plan shows it. Test mode: no real money moves.",
      inputSchema: z.strictObject({
        plan: paidPlanIdSchema.describe("The plan to buy: team or business."),
      }),
      // Not read-only (it opens a checkout), not destructive, and it reaches Stripe.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ plan }, ctx) => {
      const { role } = requireIdentity(ctx);
      if (role !== "admin") {
        return toolError(
          `403 Forbidden: upgrade_plan needs an owner or admin of your company; your role is ${role}. ` +
            "Nothing was changed. Ask a company owner or admin to upgrade.",
        );
      }

      // Second round of a URL elicitation: the user has seen (or declined)
      // Stripe's page. Nothing to do here: the webhook decides the plan.
      const answer = ctx.mcpReq.inputResponses?.pay as { action?: unknown } | undefined;
      if (answer !== undefined) {
        const accepted = answer.action === "accept";
        return {
          content: [
            {
              type: "text" as const,
              text: accepted
                ? "Stripe's checkout page was opened. The plan changes as soon as Stripe confirms the payment; call get_my_plan to see it."
                : "The checkout was not opened. Nothing was changed.",
            },
          ],
        };
      }

      let current;
      try {
        current = (await storedPlan(ctx)).plan;
      } catch {
        return toolError("Your company's plan could not be read right now. Nothing was changed. Try again in a moment.");
      }
      let checkout;
      try {
        checkout = await createCheckout(ctx, plan, current);
      } catch {
        tenantLog(ctx, "upgrade_plan: could not record the checkout");
        return toolError("The checkout could not be recorded right now. Nothing was changed. Try again in a moment.");
      }
      if (!checkout.ok) return toolError(checkout.text);

      const message =
        `Open Stripe's secure page to pay for the ${PLANS[plan].name} plan ($${PLANS[plan].priceUsd} a month, ` +
        `${PLANS[plan].monthlyUnits.toLocaleString("en-US")} units). Test mode: use a Stripe test card.`;
      if (era === "modern" && clientSupportsUrlElicitation(ctx)) {
        return inputRequired({ inputRequests: { pay: inputRequired.elicitUrl({ message, url: checkout.url }) } });
      }
      return {
        content: [
          {
            type: "text" as const,
            text:
              `${message} Give the user this link to open in their browser: ${checkout.url} ` +
              "The plan changes only after Stripe confirms the payment; then call get_my_plan.",
          },
        ],
        structuredContent: { plan, checkout_url: checkout.url },
      };
    },
  );
}
