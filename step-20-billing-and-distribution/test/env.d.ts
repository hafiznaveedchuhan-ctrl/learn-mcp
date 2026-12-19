// Vite's import.meta.glob (Vite rewrites it before the test runs in workerd).
// test/query-check.test.ts uses it to read src/*.ts as text for the source scan.
interface ImportMeta {
  glob<T = unknown>(pattern: string, options: { query: "?raw"; import: "default"; eager: true }): Record<string, T>;
}

// Bindings that exist only in tests (set in vitest.config.ts).
declare namespace Cloudflare {
  interface Env {
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
    BETTER_AUTH_SECRET: string;
    /** Step 16: the confirmation sealing key (src/confirm.ts). */
    REQUEST_STATE_KEY: string;
    /** Step 20: fake Stripe values (vitest.config.ts). */
    STRIPE_SECRET_KEY: string;
    STRIPE_WEBHOOK_SECRET: string;
    /** The test database as the OWNER role, for owner-side test helpers only (test/owner-db.ts). */
    TEST_OWNER_DATABASE_URL: string;
    /** Step 07: the enterprise test database (stockroom_test_enterprise) as the OWNER. */
    TEST_OWNER_ENTERPRISE_DATABASE_URL: string;
  }
}
