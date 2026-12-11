import { z } from "zod";
import type { CallContext } from "./identity";
import { QUERIES } from "./queries";
import { forTenant, tenantKey, tenantLog } from "./tenant";

/**
 * Company settings (step 07, Phase E; db/migrations/0008).
 *
 * The source of truth is Neon (public.company_settings, under forced RLS),
 * reached only through forTenant(). Workers KV holds a short-lived copy under
 * tenantKey(ctx, "settings") = "org:<orgId>:settings", so two companies can
 * never share a cache entry.
 *
 *   get:    KV -> (miss) Neon -> KV put with a 60 s TTL
 *   update: Neon upsert, COMMIT -> THEN delete the KV key
 *
 * Limits (TENANCY.md): KV is eventually consistent between locations, and a
 * reader that loaded the old row just before an update can put it back after
 * the delete. The 60 s TTL (KV's minimum) bounds how long either can last.
 */

/** The cache lifetime in seconds: KV's minimum, so a stale value lives at most a minute. */
export const SETTINGS_TTL_SECONDS = 60;

/** Used until an admin saves the company's settings for the first time. */
export const DEFAULT_SETTINGS = { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 0 } as const;

export const currencySchema = z
  .string()
  .regex(/^[A-Z]{3}$/, "currency must be a 3-letter ISO code in capitals, for example PKR or USD")
  .describe("The company's currency as a 3-letter ISO code in capitals, for example PKR.");

export const fiscalMonthSchema = z
  .number()
  .int("fiscal_year_start_month must be a whole number from 1 to 12")
  .min(1, "fiscal_year_start_month must be from 1 (January) to 12 (December)")
  .max(12, "fiscal_year_start_month must be from 1 (January) to 12 (December)")
  .describe("The month the fiscal year starts: 1 = January ... 12 = December. Pakistan's is 7 (July).");

export const thresholdSchema = z
  .number()
  .min(0, "sales_threshold must be 0 or more")
  .max(999_999_999_999.99, "sales_threshold is too large")
  .multipleOf(0.01, "sales_threshold may have at most 2 decimals")
  .describe("The sales amount the company treats as notable, in its own currency, 0 or more.");

/** What get and update return; also how a cached KV value is checked before it is trusted. */
export const settingsSchema = z.object({
  currency: currencySchema,
  fiscal_year_start_month: fiscalMonthSchema,
  sales_threshold: thresholdSchema,
  /** true = the company has no saved row yet; these are the defaults. */
  is_default: z.boolean(),
  /** When an admin last saved them, or null for the defaults. */
  updated_at: z.string().nullable(),
});
export type Settings = z.infer<typeof settingsSchema>;

export interface SettingsChange {
  currency?: string;
  fiscal_year_start_month?: number;
  sales_threshold?: number;
}

type SettingsRow = { currency: string; fiscal_year_start_month: number; sales_threshold: number; updated_at: string };

function fromRow(row: SettingsRow | undefined): Settings {
  if (!row) return { ...DEFAULT_SETTINGS, is_default: true, updated_at: null };
  return { ...row, is_default: false };
}

/** Read-through: the KV copy if it is there and valid, otherwise Neon (then cached). */
export async function getSettings(ctx: CallContext, kv: KVNamespace): Promise<{ settings: Settings; cached: boolean }> {
  const key = tenantKey(ctx, "settings");

  // A missing, unparsable OR malformed entry is a miss: never trust a value that fails the schema.
  const raw = await kv.get(key, "json").catch(() => null);
  const cached = settingsSchema.safeParse(raw);
  if (cached.success) return { settings: cached.data, cached: true };

  const rows = await forTenant(ctx, (db) => db.query<SettingsRow>(QUERIES.settingsGet, [db.orgId]));
  const settings = fromRow(rows[0]);
  await kv.put(key, JSON.stringify(settings), { expirationTtl: SETTINGS_TTL_SECONDS });
  return { settings, cached: false };
}

/**
 * Saves the given fields (the others keep their current value) and clears the
 * cache. forTenant returns only after COMMIT, so the key is deleted only once
 * the new row is really there; if the transaction fails, the cache is untouched.
 */
export async function updateSettings(
  ctx: CallContext,
  kv: KVNamespace,
  change: SettingsChange,
): Promise<{ settings: Settings; cacheCleared: boolean }> {
  const rows = await forTenant(ctx, (db) =>
    db.query<SettingsRow>(QUERIES.settingsUpsert, [
      db.orgId,
      change.currency ?? null,
      change.fiscal_year_start_month ?? null,
      change.sales_threshold ?? null,
      DEFAULT_SETTINGS.currency,
      DEFAULT_SETTINGS.fiscal_year_start_month,
      DEFAULT_SETTINGS.sales_threshold,
    ]),
  );
  const settings = fromRow(rows[0]);

  let cacheCleared = true;
  try {
    await kv.delete(tenantKey(ctx, "settings"));
  } catch {
    // The save is committed; only the cache copy may be up to 60 s old. No values in the log.
    cacheCleared = false;
    tenantLog(ctx, "settings cache delete failed");
  }
  return { settings, cacheCleared };
}
