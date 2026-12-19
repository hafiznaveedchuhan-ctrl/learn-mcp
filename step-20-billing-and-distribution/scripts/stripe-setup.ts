/**
 * Step 20: creates (once) the two paid plans in Stripe TEST MODE and prints
 * their price ids, for STRIPE_PRICES in src/environments.ts.
 *
 *   node --env-file=.env.stripe scripts/stripe-setup.ts [--dry-run]
 *
 * .env.stripe (git-ignored) holds STRIPE_SECRET_KEY=sk_test_... for the
 * bootcamp-only Stripe sandbox. The script refuses any key that is not a test
 * key, so it can never create anything in a live account.
 *
 * Idempotent: each price has a lookup_key (stockroom_team_monthly,
 * stockroom_business_monthly). A price that already exists is reused, never
 * duplicated, so running it twice prints the same ids.
 *
 * It prints only plan names, prices and price ids. Never the key.
 */
import Stripe from "stripe";

// The paid plans, as in src/plans.ts (that module imports other src files
// node can't load directly, so the two values are repeated here). Change them
// together with src/plans.ts; a price change in Stripe means a NEW price id.
const PAID_PLAN_IDS = ["team", "business"] as const;
type PaidPlanId = (typeof PAID_PLAN_IDS)[number];
const PLANS: Record<PaidPlanId, { name: string; priceUsd: number }> = {
  team: { name: "Team", priceUsd: 29 },
  business: { name: "Business", priceUsd: 99 },
};

const dryRun = process.argv.includes("--dry-run");
const key = process.env.STRIPE_SECRET_KEY ?? "";
if (!key.startsWith("sk_test_")) {
  console.error("STRIPE_SECRET_KEY must be a Stripe TEST secret key (sk_test_...) in .env.stripe. Nothing was done.");
  process.exit(1);
}

const lookupKey = (plan: PaidPlanId) => `stockroom_${plan}_monthly`;
const stripe = new Stripe(key, { maxNetworkRetries: 2 });

const found = await stripe.prices.list({ lookup_keys: PAID_PLAN_IDS.map(lookupKey), active: true, limit: 10 });
const ids: Record<string, string> = {};
for (const plan of PAID_PLAN_IDS) {
  const p = PLANS[plan];
  const existing = found.data.find((price) => price.lookup_key === lookupKey(plan));
  if (existing) {
    ids[plan] = existing.id;
    console.log(`${p.name}: already exists, ${existing.id}`);
    continue;
  }
  if (dryRun) {
    console.log(`${p.name}: would create $${p.priceUsd}/month (lookup_key ${lookupKey(plan)})`);
    continue;
  }
  const created = await stripe.prices.create({
    currency: "usd",
    unit_amount: p.priceUsd * 100,
    recurring: { interval: "month" },
    lookup_key: lookupKey(plan),
    product_data: { name: `Stockroom ${p.name}` },
    metadata: { plan },
  });
  ids[plan] = created.id;
  console.log(`${p.name}: created $${p.priceUsd}/month, ${created.id}`);
}

if (!dryRun) {
  console.log("\nPut these in STRIPE_PRICES in src/environments.ts:");
  console.log(`  team: "${ids.team}",\n  business: "${ids.business}",`);
}
