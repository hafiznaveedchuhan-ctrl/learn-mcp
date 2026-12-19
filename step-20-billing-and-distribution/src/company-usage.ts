import { DurableObject } from "cloudflare:workers";
import { PLANS, planIdSchema, usageMonth, type PlanId } from "./plans";

/**
 * Step 20: CompanyUsage, ONE Durable Object per company, named "org:<orgId>"
 * (src/user-state-client.ts, rule R3) from the verified token, or for the
 * Stripe webhook from the company its stored Checkout record names. Never from
 * tool input, so no call can spend or read another company's units.
 *
 * It holds two small things:
 *   - this month's usage in units (the meter), and
 *   - a CACHE of the company's plan. The source of truth is Neon
 *     (public.company_plans, written only by the Stripe webhook). The cache is
 *     trusted for PLAN_CACHE_MS, then the gate reads Neon again, so a plan
 *     change the webhook could not push here still arrives within minutes.
 *
 * Why a Durable Object and not a Neon UPDATE: an object runs ONE request at a
 * time, so twenty simultaneous calls are counted one after another and can't
 * all read "5 left" (README instruction 5). The meter is small, per company and
 * must be exact; that is what Durable Objects are for (AGENTS.md).
 *
 * Storage is the object's own SQLite; nothing is kept in class fields.
 */

/** How long the cached plan is trusted before the gate re-reads it from Neon. */
export const PLAN_CACHE_MS = 5 * 60_000;

export type Reservation =
  | { ok: true; plan: PlanId; used: number; limit: number; month: string }
  | { ok: false; reason: "no_plan" }
  | { ok: false; reason: "limit"; plan: PlanId; used: number; limit: number; month: string };

export interface UsageStatus {
  plan: PlanId | null;
  used: number;
  limit: number | null;
  month: string;
}

const SQL = {
  create: `CREATE TABLE IF NOT EXISTS usage (
             id INTEGER PRIMARY KEY CHECK (id = 1),
             month TEXT NOT NULL,
             used INTEGER NOT NULL DEFAULT 0,
             plan TEXT,
             plan_changed_at INTEGER NOT NULL DEFAULT 0,
             plan_checked_at INTEGER NOT NULL DEFAULT 0)`,
  seed: "INSERT OR IGNORE INTO usage (id, month) VALUES (1, ?)",
  read: "SELECT month, used, plan, plan_changed_at, plan_checked_at FROM usage WHERE id = 1",
  resetMonth: "UPDATE usage SET month = ?, used = 0 WHERE id = 1",
  setUsed: "UPDATE usage SET used = ? WHERE id = 1",
  setPlan: "UPDATE usage SET plan = ?, plan_changed_at = ?, plan_checked_at = ? WHERE id = 1",
} as const;

type Row = { month: string; used: number; plan: string | null; plan_changed_at: number; plan_checked_at: number };

export class CompanyUsage extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(SQL.create);
      this.ctx.storage.sql.exec(SQL.seed, usageMonth());
    });
  }

  /** The row, with the month rolled over to `now`'s month (usage starts again from 0). */
  private row(now: number): Row {
    const sql = this.ctx.storage.sql;
    const row = sql.exec<Row>(SQL.read).one();
    const month = usageMonth(now);
    if (row.month !== month) {
      sql.exec(SQL.resetMonth, month);
      return { ...row, month, used: 0 };
    }
    return row;
  }

  /** The cached plan, or null when there is none or it is older than PLAN_CACHE_MS. */
  private freshPlan(row: Row, now: number): PlanId | null {
    const parsed = planIdSchema.safeParse(row.plan);
    if (!parsed.success) return null;
    return now - row.plan_checked_at <= PLAN_CACHE_MS ? parsed.data : null;
  }

  /**
   * Takes `units` from this month's allowance if they fit, all or nothing.
   * "no_plan": the gate must load the plan from Neon (setPlan) and try again.
   * `now` is for tests only (a moved clock).
   */
  reserve(units: number, now: number = Date.now()): Reservation {
    if (!Number.isInteger(units) || units < 0) throw new Error("units must be a whole number, 0 or more");
    const row = this.row(now);
    const plan = this.freshPlan(row, now);
    if (!plan) return { ok: false, reason: "no_plan" };
    const limit = PLANS[plan].monthlyUnits;
    if (row.used + units > limit) return { ok: false, reason: "limit", plan, used: row.used, limit, month: row.month };
    const used = row.used + units;
    this.ctx.storage.sql.exec(SQL.setUsed, used);
    return { ok: true, plan, used, limit, month: row.month };
  }

  /**
   * Gives units back: the call was refused, or is waiting for the user's
   * confirmation, so it did no costly work. Only within the same month, and
   * never below 0.
   */
  release(units: number, month: string, now: number = Date.now()): void {
    if (!Number.isInteger(units) || units <= 0) return;
    const row = this.row(now);
    if (row.month !== month) return;
    this.ctx.storage.sql.exec(SQL.setUsed, Math.max(0, row.used - units));
  }

  /**
   * Caches the plan. `changedAt` is the time of the Stripe event (ms) behind
   * it; an older one never replaces a newer one, the same rule as in Neon.
   * Returns whether the plan was applied.
   */
  setPlan(plan: PlanId, changedAt: number, now: number = Date.now()): boolean {
    planIdSchema.parse(plan);
    const row = this.row(now);
    if (changedAt < row.plan_changed_at) {
      // Older than what we have: keep the plan, but it is still confirmed fresh.
      this.ctx.storage.sql.exec(SQL.setPlan, row.plan, row.plan_changed_at, now);
      return false;
    }
    this.ctx.storage.sql.exec(SQL.setPlan, plan, changedAt, now);
    return true;
  }

  /** Plan (if cached and fresh) and this month's usage, without spending anything. */
  status(now: number = Date.now()): UsageStatus {
    const row = this.row(now);
    const plan = this.freshPlan(row, now);
    return { plan, used: row.used, limit: plan ? PLANS[plan].monthlyUnits : null, month: row.month };
  }

  /**
   * TEST ONLY: sets this month's usage, so a test can start a company near its
   * limit. No tool, route or handler calls it.
   */
  setUsedForTest(used: number, now: number = Date.now()): void {
    if (!Number.isInteger(used) || used < 0) throw new Error("used must be a whole number, 0 or more");
    this.row(now);
    this.ctx.storage.sql.exec(SQL.setUsed, used);
  }
}
