/**
 * The ONE list of tenant databases (step 07, TENANCY.md section 2).
 *
 * Each entry is a Hyperdrive binding the Worker may open, the tier it serves,
 * and the Neon database it points at. Three things read this list:
 *   - the tenant router (src/tenant.ts, src/db.ts): a company's tenant row
 *     (D1) names a binding, and only a binding listed HERE, for the SAME tier,
 *     is ever opened. Any other value is refused (403);
 *   - scripts/migrate-all.ts: runs the same numbered migrations on every
 *     database listed here, so none falls behind;
 *   - the tests: the matching test databases on branch step-08-test.
 *
 * Adding an enterprise company with its own database = one new entry here,
 * one new Hyperdrive binding in cloudflare.config.ts, then migrate-all.
 *
 * No imports, so Node scripts can import this file directly.
 */
export const TENANT_DATABASES = {
  HYPERDRIVE: { tier: "shared", database: "neondb", testDatabase: "stockroom_test" },
  HYPERDRIVE_ENTERPRISE: { tier: "enterprise", database: "stockroom_enterprise", testDatabase: "stockroom_test_enterprise" },
} as const;

/** A Hyperdrive binding name the router may open. */
export type TenantBinding = keyof typeof TENANT_DATABASES;

/** The shared tier's binding: the shared tables with row-level security. */
export const SHARED_BINDING: TenantBinding = "HYPERDRIVE";

/** Every binding in the list, in a fixed order (shared first). */
export const TENANT_BINDINGS = Object.keys(TENANT_DATABASES) as TenantBinding[];

/** The value if it names a listed binding; otherwise undefined (the caller refuses). */
export function toTenantBinding(value: unknown): TenantBinding | undefined {
  return typeof value === "string" && Object.hasOwn(TENANT_DATABASES, value) ? (value as TenantBinding) : undefined;
}
