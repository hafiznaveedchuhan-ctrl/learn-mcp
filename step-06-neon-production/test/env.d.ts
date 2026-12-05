// Bindings that exist only in tests (set in vitest.config.ts).
declare namespace Cloudflare {
  interface Env {
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
    BETTER_AUTH_SECRET: string;
    /** The test database as the OWNER role, for owner-side test helpers only (test/owner-db.ts). */
    TEST_OWNER_DATABASE_URL: string;
  }
}
