import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The same Better Auth migrations the real D1 database gets, applied to the
// test database before the tests run (see test/apply-migrations.ts).
const migrations = await readD1Migrations("./migrations");

// Runs the tests inside the real Workers runtime (workerd), using the same
// wrangler config (and compatibility date) the Worker is deployed with.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: migrations,
          // Test-only values, so tests never depend on your .dev.vars. This
          // "secret" protects nothing: it only signs tokens inside the tests.
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
          // https, so tokens are minted for https://example.com/mcp like a real deploy.
          BETTER_AUTH_URL: "https://example.com",
        },
      },
    }),
  ],
  test: {
    setupFiles: ["./test/apply-migrations.ts"],
    // Since step 04 the Worker bundles Better Auth, so the first request in a
    // test file waits for a bigger module to load, and the tests sign users in
    // through the real OAuth flow. The 5 s default was too tight; 30 s still
    // catches a real hang.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
