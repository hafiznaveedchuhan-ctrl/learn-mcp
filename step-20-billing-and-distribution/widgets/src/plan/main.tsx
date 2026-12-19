/**
 * Step 20: the Plan widget, shown with get_my_plan: the company's plan, this
 * month's usage and when it starts again.
 *
 * - The data comes ONLY from get_my_plan's result, which the server read for
 *   the signed-in user's company. This page decides nothing: the plan check
 *   runs on the server on every call (book lesson 20.15, "nothing in the page
 *   decides who has paid, because anyone who uses the page can read it").
 * - No checkout here, and no card field: the only button opens the plans
 *   page OUTSIDE the chat through the host (app.openLink), and only when the
 *   server sent a plans_url (it sends none for a ChatGPT directory build).
 *   Upgrading itself is the upgrade_plan tool, which opens Stripe's own page.
 * - Every value is rendered by React as TEXT, and usage is said in words as
 *   well as shown as a bar, never by colour alone.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import "../shared/base.css";
import { useHostApp } from "../shared/host.ts";
import "./plan.css";

/** get_my_plan's structuredContent (src/server.ts outputSchema), checked before use. */
const PlanSchema = z.object({
  plan: z.string(),
  plan_name: z.string(),
  used: z.number(),
  limit: z.number(),
  remaining: z.number(),
  month: z.string(),
  resets_at: z.string(),
  background_work: z.boolean(),
  plans_url: z.string().url().nullable(),
});

const count = new Intl.NumberFormat();

function PlanCard() {
  const { app, toolResult, connectError } = useHostApp("Plan");

  if (connectError) return <p className="sub">{connectError}</p>;
  if (!toolResult) return <p className="sub">Loading your plan…</p>;
  if (toolResult.isError) return <p className="sub">{toolResult.text}</p>;
  const parsed = PlanSchema.safeParse(toolResult.structuredContent);
  if (!parsed.success) return <p className="sub">{toolResult.text}</p>;
  const p = parsed.data;
  const share = p.limit > 0 ? Math.min(100, Math.round((p.used / p.limit) * 100)) : 100;
  const full = p.remaining <= 0;
  const plansUrl = p.plans_url;

  return (
    <section aria-label="Your plan">
      <h1>{p.plan_name} plan</h1>
      <p>
        <progress max={100} value={share} aria-label={`${share}% of this month's units used`} /> {share}% used
      </p>
      <p>
        {count.format(p.used)} of {count.format(p.limit)} units used in {p.month}, {count.format(p.remaining)} left.
        {full ? " The limit is reached: new requests are refused until usage starts again." : ""}
      </p>
      <p className="sub">Usage starts again on {p.resets_at.slice(0, 10)} (UTC).</p>
      <p className="sub">Imports and sales reports: {p.background_work ? "included" : "not included"}.</p>
      {plansUrl && app && (
        <button type="button" onClick={() => void app.openLink({ url: plansUrl })}>
          See plans
        </button>
      )}
    </section>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <PlanCard />
    </StrictMode>,
  );
}
