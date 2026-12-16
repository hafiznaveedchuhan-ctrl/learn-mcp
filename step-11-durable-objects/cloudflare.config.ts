/**
 * Step 10, Phase B: the Worker's configuration for the Cloudflare CLI (cf 1.x),
 * replacing step 09's wrangler.jsonc. Written by hand from the installed types
 * (cf/config = @cloudflare/config): `cf migrate` detected this project as a Vite
 * single-page app (the widgets use Vite) and would have dropped the entrypoint
 * and every binding (step 10's phase-A-plan.txt, Phase B RESULT). Step 11
 * copied it from step 10 and changed only names, ids and placeholders.
 *
 * Bundling settings (the zod/v4 alias) are not here: with the Vite bundler they
 * live in vite.config.ts (and vitest.config.ts for the tests).
 */
import { bindings, defineConfig, exports } from "cf/config";
// The cf-worker attribute lets the types infer the Worker's exports (exports.default in tests).
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// A function config, so local dev can use its own origin (see BETTER_AUTH_URL below).
// `mode` is "development" for `npm run dev` (cf dev / Vite), "test" in Vitest and
// "production" or undefined for build and deploy.
export default defineConfig(({ mode }) => ({
  worker: {
    // Each step deploys as its own Worker, so earlier steps stay live while they are graded.
    name: "learn-mcp-step-11",
    entrypoint,
    // Step 11 was created 2026-12-16 (UTC), but the date stays 2026-12-04 because
    // of the TESTS: @cloudflare/vitest-plugin 1.10.0 (the one steps 09 and 10 were
    // green on; 1.11.3 timed out under load, step 10's phase-A-plan.txt Phase B
    // RESULT) runs workerd 1.20261127.1, whose newest supported date is
    // 2026-12-04 (a later date fails with "the newest date supported by this
    // server binary is 2026-12-04"). cf dev, build and deploy run workerd
    // 1.20261208.1, which accepts dates up to 2026-12-22; the test runtime is
    // the only limit.
    // No nodejs_compat flag: Node.js compatibility is on by default for dates
    // from 2026-08-04.
    compatibilityDate: "2026-12-04",
    observability: { enabled: true },
    // Step 11: the UserState Durable Object class (src/user-state.ts), one object
    // per signed-in user in one company, with its own SQLite storage. Declaring
    // it here replaces Wrangler's `migrations` list. The Worker reaches its own
    // class through `exports.UserState` (cloudflare:workers), so no separate
    // binding is needed (the cf/config types: "For this Worker's own exports,
    // use ctx.exports instead").
    exports: {
      UserState: exports.durableObject({ storage: "sqlite" }),
    },
    // Serve ONLY the one workers.dev URL that BETTER_AUTH_URL names. Preview URLs
    // have a different host, but tokens are minted for <BETTER_AUTH_URL>/mcp, so
    // sign-in there would be broken and each preview would be one more public copy.
    workersDev: true,
    previewUrls: false,
    env: {
      // Public origin of this Worker: Better Auth's base URL, and the base of the
      // MCP resource (<BETTER_AUTH_URL>/mcp) every access token is minted for.
      // Not a secret. Under cf, .dev.vars feeds only bindings.secret() values, so it
      // can no longer override a text binding as it did under Wrangler. Local dev
      // gets its own origin here instead (vite.config.ts pins port 8787), so the
      // issuer and the token audience match the local server.
      BETTER_AUTH_URL: bindings.text(
        mode === "development" ? "http://localhost:8787" : "https://learn-mcp-step-11.hafiznaveedchuhan.workers.dev",
      ),
      // Set by the learner with `npx cf workers secrets update BETTER_AUTH_SECRET`
      // (in their own terminal); locally from .dev.vars, in tests from vitest.config.ts.
      BETTER_AUTH_SECRET: bindings.secret(),

      // Since step 06 the Worker reaches Neon ONLY through Hyperdrive, as the
      // least-privilege stockroom_connector role (migration 0005); no connection
      // string is ever here or a Worker secret. Step 11 has its OWN configs, for
      // branch step-11 (from step-10, in the learn-mcp-step-10 Neon project; the
      // role's DIRECT string). Query caching is OFF on both: the cache keys on the
      // query text, not on the company set inside the transaction (book lesson 19.9).
      // PLACEHOLDER ids until the learner creates the configs
      // (scripts/create-hyperdrive.ts). A deploy with a placeholder fails, which is
      // what we want. An id is not a secret; the passwords live only inside the
      // Hyperdrive configs.
      // Local dev and tests: the connection string comes from the git-ignored
      // .env.local (npm run dev) or vitest.config.ts (tests), never from this file.
      HYPERDRIVE: bindings.hyperdrive({
        id: "9d913960f723462cbbe7bce5bcd2a959",
        dev: { connectionString: process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE },
      }),
      // Since step 07, the enterprise tier: Lahore Supplies' OWN database
      // (stockroom_enterprise on branch step-11). Every Hyperdrive binding here
      // must also be listed in src/tenant-databases.ts, or the router never opens it.
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
        id: "7b8a86ef02844914a3f4d3bb26e4e27b",
        dev: { connectionString: process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE },
      }),

      // Better Auth's database (users, sessions, OAuth clients, companies,
      // members, tenant routing). D1 holds auth data only. Migrations live in
      // ./migrations (cf d1 migrations apply <id> --dir migrations).
      AUTH_DB: bindings.d1({ name: "learn-mcp-step-11-auth", id: "ad870162-a3dc-4771-b2f0-ba1b1f58d99c" }),

      // Since step 07, Phase E: a short-lived cache of each company's settings
      // (the source of truth is Neon). Keys are always "org:<orgId>:settings",
      // built with tenantKey() in src/tenant.ts.
      SETTINGS_CACHE: bindings.kv({ id: "d299742f8f25408f9499d6055d265229" }),

      // Since step 08: Workers AI, for bge-m3 embeddings (src/embed.ts). It has no
      // local version, so `npm run dev` calls the real model remotely. The tests
      // never call it (the test embedder is used instead; test/embed.test.ts checks
      // that nothing in this file can select it).
      AI: bindings.ai({ dev: { remote: true } }),
    },
  },
}));
