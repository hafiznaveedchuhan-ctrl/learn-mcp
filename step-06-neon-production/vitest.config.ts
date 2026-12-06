import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { builtinModules } from "node:module";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The same Better Auth migrations the real D1 database gets, applied to the
// test database before the tests run (see test/apply-migrations.ts).
const migrations = await readD1Migrations("./migrations");

// The Neon test database (branch step-06-test, database stockroom_test) comes
// from the git-ignored .env.test. Its value is never printed. Without it the
// run stops here with a clear message instead of skipping the database tests.
if (!existsSync(".env.test")) {
  throw new Error("Missing .env.test: create it with TEST_DATABASE_URL for the stockroom_test database (see .env.example).");
}
process.loadEnvFile(".env.test");
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl) throw new Error(".env.test must define TEST_DATABASE_URL (see .env.example).");

// Step 06: the Worker under test reaches the test database the way the real one
// does, through its HYPERDRIVE binding, as the least-privilege connector role.
// TEST_DATABASE_URL is the OWNER (it wipes and migrates the database); the
// connector gets a fresh random password on every run, set on the test branch
// by test/global-setup.ts, so no test password is ever stored or typed.
// Miniflare reads the Hyperdrive connection string from this variable, the same
// one `npm run dev` loads from .env.local. Nothing here is ever printed.
const connectorPassword = randomBytes(24).toString("hex");
process.env.STOCKROOM_TEST_CONNECTOR_PASSWORD = connectorPassword; // read by test/global-setup.ts
const connectorUrl = new URL(testDatabaseUrl);
connectorUrl.username = "stockroom_connector";
connectorUrl.password = connectorPassword;
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = connectorUrl.toString();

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
          // TEST-ONLY: the owner's string, for test helpers that do the owner's
          // work (fixtures, seeds, catalog checks; test/owner-db.ts). The Worker's
          // own code never reads it: src/db.ts uses only the HYPERDRIVE binding.
          // Both point at the test database, never step-06 or step-06-dev.
          TEST_OWNER_DATABASE_URL: testDatabaseUrl,
        },
      },
    }),
  ],
  test: {
    // Node side, once per run: wipe stockroom_test (after the name guard) and run every migration.
    globalSetup: ["./test/global-setup.ts"],
    setupFiles: ["./test/apply-migrations.ts"],
    // pg is a CommonJS package whose files require() each other. Inside the
    // Workers test runtime those requires can't be resolved one by one, so Vite
    // pre-bundles pg into one module first (Cloudflare's "module resolution"
    // known issue). Node's built-in modules (net, events, dns, ...) stay
    // external: the Workers runtime provides them (Node.js compatibility).
    // Wrangler's own build for deploy bundles pg with esbuild, so this is test-only.
    deps: {
      optimizer: {
        ssr: {
          enabled: true,
          include: ["pg"],
          rolldownOptions: { external: [...builtinModules, /^node:/] },
        },
      },
    },
    // Since step 04 the Worker bundles Better Auth, so the first request in a
    // test file waits for a bigger module to load, and the tests sign users in
    // through the real OAuth flow. The 5 s default was too tight. Step 05 adds
    // round trips to Neon as well.
    //
    // Step 06 Phase D: in tests, the Hyperdrive binding connects straight from
    // this machine to Neon, and opening one connection takes about 2.5 s here.
    // forTenant() adds BEGIN, set_config and COMMIT (3 more round trips) to
    // every tool call, and the data matrix adds many calls. With every test file
    // running at once, the network and the small test compute got overloaded:
    // timeouts, and one dropped connection. So: at most 3 files at a time, and
    // 60 s per test (still catches a real hang). Deployed, Hyperdrive sits next
    // to Neon and these round trips cost milliseconds.
    maxWorkers: 3,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
