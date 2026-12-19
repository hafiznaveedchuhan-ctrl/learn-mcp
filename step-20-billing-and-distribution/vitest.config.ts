import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { builtinModules } from "node:module";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { databaseUrlFor } from "./scripts/migrations.ts";
import { TENANT_DATABASES } from "./src/tenant-databases.ts";

// The same Better Auth migrations the real D1 database gets, applied to the
// test database before the tests run (see test/apply-migrations.ts).
const migrations = await readD1Migrations("./migrations");

// The Neon test database (branch step-20-dev, database stockroom_test) comes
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

// Step 07: one Hyperdrive binding per tenant database (src/tenant-databases.ts),
// each pointed at its own TEST database on branch step-20-dev. Only the
// database name in the path changes, so no new secret is needed.
const ownerUrlByBinding: Record<string, string> = {};
for (const [binding, { testDatabase }] of Object.entries(TENANT_DATABASES)) {
  process.env[`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`] = databaseUrlFor(connectorUrl.toString(), testDatabase);
  ownerUrlByBinding[binding] = databaseUrlFor(testDatabaseUrl, testDatabase);
}

// Runs the tests inside the real Workers runtime (workerd), using the same
// cloudflare.config.ts (and compatibility date) the Worker is deployed with
// (step 10, Phase B: `config: true` replaces step 09's wrangler configPath).
// Its Hyperdrive dev connection strings read the CLOUDFLARE_HYPERDRIVE_LOCAL_*
// variables set above, so they point at the test databases.
export default defineConfig({
  // Step 10, Phase B: the zod/v4 alias moved from wrangler.jsonc to the Vite
  // configs (vite.config.ts for the build, here for the tests).
  resolve: { alias: { "zod/v4": "zod" } },
  plugins: [
    cloudflareTest({
      config: true,
      // Step 08, Phase C: no remote proxy session, so the tests need no
      // Cloudflare login and no network for Workers AI, and can never spend
      // neurons. The AI binding is never called in tests (the test embedder
      // below is used instead; test/embed.test.ts checks).
      remoteBindings: false,
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: migrations,
          // Test-only values, so tests never depend on your .dev.vars. This
          // "secret" protects nothing: it only signs tokens inside the tests.
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
          // Step 16: seals confirmation states (src/confirm.ts). Test-only, at least 32 bytes.
          REQUEST_STATE_KEY: "test-only-request-state-key-not-used-anywhere-else-0123456789",
          // Step 20: FAKE Stripe values. No test reaches Stripe: test/billing-helpers.ts
          // answers api.stripe.com itself and signs webhooks with this test secret.
          STRIPE_SECRET_KEY: "sk_test_fake_key_for_tests_only",
          STRIPE_WEBHOOK_SECRET: "whsec_test_only_secret_not_used_anywhere_else_012345",
          STRIPE_PRICE_TEAM: "price_test_team",
          STRIPE_PRICE_BUSINESS: "price_test_business",
          UPSELL: "on",
          // https, so tokens are minted for https://example.com/mcp like a real deploy.
          BETTER_AUTH_URL: "https://example.com",
          // TEST-ONLY: the owner's string, for test helpers that do the owner's
          // work (fixtures, seeds, catalog checks; test/owner-db.ts). The Worker's
          // own code never reads it: src/db.ts uses only the HYPERDRIVE binding.
          // Both point at the test database, never a live branch (step-09, step-08 or step-08-dev).
          TEST_OWNER_DATABASE_URL: ownerUrlByBinding.HYPERDRIVE!,
          // Step 07: the owner on the enterprise test database (stockroom_test_enterprise).
          TEST_OWNER_ENTERPRISE_DATABASE_URL: ownerUrlByBinding.HYPERDRIVE_ENTERPRISE!,
          // Step 08, Phase C: TEST-ONLY. Selects the deterministic test embedder
          // (src/test-embedder.ts) in selectEmbedder(). Set here and nowhere
          // else: never in cloudflare.config.ts (test/embed.test.ts scans for it).
          TEST_EMBEDDER: "hash-bow-v1",
          // Step 15: TEST-ONLY webhook hosts that skip the DNS lookup and the
          // endpoint challenge in events/subscribe (src/events-ext.ts), so no
          // test calls the internet. Never in cloudflare.config.ts
          // (test/events-protocol.test.ts checks).
          TEST_WEBHOOK_HOSTS: "hooks.stockroom-test.com",
        },
      },
    }),
  ],
  // Step 08, Phase C: a constant only the TEST build has. selectEmbedder()
  // also requires it, so a deployed Worker (built by cf build, which never
  // defines it) can't use the test embedder even if someone sets a secret
  // named TEST_EMBEDDER.
  define: {
    __TEST_BUILD__: "true",
  },
  test: {
    // Node side, once per run: wipe stockroom_test (after the name guard) and run every migration.
    globalSetup: ["./test/global-setup.ts"],
    setupFiles: ["./test/apply-migrations.ts"],
    // pg is a CommonJS package whose files require() each other. Inside the
    // Workers test runtime those requires can't be resolved one by one, so Vite
    // pre-bundles pg into one module first (Cloudflare's "module resolution"
    // known issue). Node's built-in modules (net, events, dns, ...) stay
    // external: the Workers runtime provides them (Node.js compatibility).
    // The deploy build (cf build, Vite) bundles pg itself, so this is test-only.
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
