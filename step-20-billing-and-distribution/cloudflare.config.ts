/**
 * Step 10, Phase B: the Worker's configuration for the Cloudflare CLI (cf 1.x),
 * replacing step 09's wrangler.jsonc. Written by hand from the installed types
 * (cf/config = @cloudflare/config): `cf migrate` detected this project as a Vite
 * single-page app (the widgets use Vite) and would have dropped the entrypoint
 * and every binding (step 10's phase-A-plan.txt, Phase B RESULT). Step 11
 * copied it from step 10, and step 12 from step 11, changing only names, ids
 * and placeholders.
 *
 * Bundling settings (the zod/v4 alias) are not here: with the Vite bundler they
 * live in vite.config.ts (and vitest.config.ts for the tests).
 */
import { bindings, defineConfig, exports, triggers } from "cf/config";
import type { ImportBatchMessage } from "./src/imports.ts";
import type { EventMessage } from "./src/outbox.ts";
// The cf-worker attribute lets the types infer the Worker's exports (exports.default in tests).
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
// The Worker's names, origin and resource ids (src/environments.ts).
import { ORIGINS, RESOURCE_IDS, STRIPE_PRICES, resourceNames, type DeployEnv } from "./src/environments.ts";


// A function config with MODES (developers.cloudflare.com/cf/projects/#modes).
//   development  npm run dev (cf dev): local origin, local D1/KV/queues, branch step-20-dev
//   test         Vitest: the test databases on branch step-20-dev (vitest.config.ts)
//   production   cf build / cf deploy (the default): learn-mcp-step-20 on workers.dev, branch step-20
// Step 19 drops step 18's staging mode: one Worker, so step 18's domains and
// Workers stay untouched while step 18 is graded.
// Local modes reuse production's names but never its data: their bindings are local.
export default defineConfig(({ mode }) => {
  const target: DeployEnv = "production";
  const names = resourceNames(target);
  const ids = RESOURCE_IDS[target];
  return {
  worker: {
    // Each step deploys as its own Worker, so earlier steps stay live while they are graded.
    name: names.worker,
    entrypoint,
    // Steps 11 to 13 were created 2026-12-16 and steps 14 to 17 on 2026-12-17 (UTC), but the date stays 2026-12-04 because
    // of the TESTS: @cloudflare/vitest-plugin 1.10.0 (the one steps 09 and 10 were
    // green on; 1.11.3 timed out under load, step 10's phase-A-plan.txt Phase B
    // RESULT) runs workerd 1.20261127.1, whose newest supported date is
    // 2026-12-04 (a later date fails with "the newest date supported by this
    // server binary is 2026-12-04"). cf dev, build and deploy run workerd
    // 1.20261208.1, which accepts dates up to 2026-12-22; the test runtime is
    // the only limit.
    // No Node.js compatibility flag is set: it is on by default for dates
    // from 2026-08-04.
    compatibilityDate: "2026-12-04",
    // Step 17 (OBSERVABILITY.md): Workers Logs (every console line, plus one
    // invocation log per request) and Workers traces (automatic spans for
    // fetch, D1, KV, Durable Objects, queues and Workflows, plus our custom
    // spans in src/tracing.ts). Every request is sampled (rate 1) while the
    // server is small; lower it when traffic grows, since stored traces count
    // toward Cloudflare Observability usage.
    observability: {
      enabled: true,
      logs: { enabled: true, invocationLogs: true },
      traces: { enabled: true, headSamplingRate: 1 },
    },
    // Step 11: the UserState Durable Object class (src/user-state.ts), one object
    // per signed-in user in one company, with its own SQLite storage. Declaring
    // it here replaces Wrangler's `migrations` list. The Worker reaches its own
    // class through `exports.UserState` (cloudflare:workers), so no separate
    // binding is needed (the cf/config types: "For this Worker's own exports,
    // use ctx.exports instead").
    exports: {
      UserState: exports.durableObject({ storage: "sqlite" }),
      // Step 20: one CompanyUsage object per company ("org:<orgId>"): the plan
      // cache and the monthly meter every tool call goes through (src/company-usage.ts).
      CompanyUsage: exports.durableObject({ storage: "sqlite" }),
      // Step 13: the year-end report Workflow (src/report-workflow.ts). Declaring it
      // here creates it on deploy; its instances run inside THIS Worker.
      SalesReportWorkflow: exports.workflow({ name: names.salesReportWorkflow }),
    },
    // Step 19: serve ONLY the workers.dev address that BETTER_AUTH_URL names.
    // Tokens are minted for <BETTER_AUTH_URL>/mcp, so a preview URL would be a
    // second public copy where sign-in is broken: preview URLs stay off. No
    // custom domain: step 18's domains belong to step 18.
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
        mode === "development" ? "http://localhost:8787" : ORIGINS[target],
      ),
      // Step 18: which environment this Worker is, so the queue consumers know
      // their own queue names at run time (src/environments.ts, deployEnvOf).
      // Kept in step 19 for logs; with one environment it no longer picks names.
      DEPLOY_ENV: bindings.text(mode ?? "production"),
      // Set by the learner with `npx cf workers secrets update BETTER_AUTH_SECRET`
      // (in their own terminal); locally from .dev.vars, in tests from vitest.config.ts.
      BETTER_AUTH_SECRET: bindings.secret(),

      // Step 20: Stripe, in TEST MODE only (a bootcamp-only sandbox). Read ONLY by
      // src/billing.ts (ARCHITECTURE.md R7). The learner sets both in their own
      // terminal: `npx cf workers secrets update STRIPE_SECRET_KEY` (sk_test_...)
      // and `... STRIPE_WEBHOOK_SECRET` (whsec_..., from the webhook endpoint).
      // Tests use fake values from vitest.config.ts; no test calls Stripe.
      STRIPE_SECRET_KEY: bindings.secret(),
      STRIPE_WEBHOOK_SECRET: bindings.secret(),
      // The Stripe test-mode price of each paid plan (not secrets: ids). Made by
      // scripts/stripe-setup.ts; the webhook maps a subscription's price back to a
      // plan through these, never through the event's metadata.
      STRIPE_PRICE_TEAM: bindings.text(STRIPE_PRICES.team),
      STRIPE_PRICE_BUSINESS: bindings.text(STRIPE_PRICES.business),
      // "on": a limit or plan answer carries the upgrade link. "off" for a build
      // listed in ChatGPT's directory, which may not promote upgrades or link to
      // checkout (OpenAI's guidelines, section 5.1; DISTRIBUTION.md). Limits stay.
      UPSELL: bindings.text("on"),

      // Since step 06 the Worker reaches Neon ONLY through Hyperdrive, as the
      // least-privilege stockroom_connector role (migration 0005); no connection
      // string is ever here or a Worker secret. Step 20 has its OWN
      // pair of configs, for branch step-20 in the Neon project learn-mcp-step-18
      // (the connector role's DIRECT string, with this branch's own password),
      // created with scripts/create-hyperdrive.ts. Query
      // caching is OFF on both: the cache keys on the query text, not on the
      // company set inside the transaction (book lesson 19.9). An id is not a
      // secret; the passwords live only inside the Hyperdrive configs.
      // Local dev and tests: the connection string comes from the git-ignored
      // .env.local (npm run dev) or vitest.config.ts (tests), never from this file.
      HYPERDRIVE: bindings.hyperdrive({
        id: ids.hyperdriveShared,
        dev: { connectionString: process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE },
      }),
      // Since step 07, the enterprise tier: Lahore Supplies' OWN database
      // (stockroom_enterprise on this environment's branch). Every Hyperdrive binding here
      // must also be listed in src/tenant-databases.ts, or the router never opens it.
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
        id: ids.hyperdriveEnterprise,
        dev: { connectionString: process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE },
      }),

      // Better Auth's database (users, sessions, OAuth clients, companies,
      // members, tenant routing). D1 holds auth data only. Migrations live in
      // ./migrations (cf d1 migrations apply <id> --dir migrations).
      AUTH_DB: bindings.d1({ name: names.auth, id: ids.d1 }),

      // Since step 07, Phase E: a short-lived cache of each company's settings
      // (the source of truth is Neon). Keys are always "org:<orgId>:settings",
      // built with tenantKey() in src/tenant.ts.
      SETTINGS_CACHE: bindings.kv({ id: ids.kv }),

      // Since step 08: Workers AI, for bge-m3 embeddings (src/embed.ts). It has no
      // local version, so `npm run dev` calls the real model remotely. The tests
      // never call it (the test embedder is used instead; test/embed.test.ts checks
      // that nothing in this file can select it).
      AI: bindings.ai({ dev: { remote: true } }),

      // Step 12: the PRODUCER side of the order-imports queue. bulk_import_orders
      // sends each batch of 50 rows here (src/server.ts); the message type is
      // checked at compile time and again by the consumer at run time.
      ORDER_IMPORTS: bindings.queue<ImportBatchMessage>({ name: names.orderImports }),

      // Step 15: the PRODUCER side of the events queue. create_order and
      // submit_draft send one message per new event AFTER their transaction
      // commits (src/outbox.ts): only the event id and the tenant envelope,
      // never the payload. Delivery to webhooks happens in the consumer below,
      // so a slow subscriber never slows a tool call.
      EVENTS: bindings.queue<EventMessage>({ name: names.events }),

      // Step 13: the binding the tools use to start, look up and signal report runs
      // (create, get, status, sendEvent). A binding rather than ctx.exports, so the
      // tests can introspect instances (cloudflare:test needs a binding for that).
      SALES_REPORT: bindings.workflow({
        name: names.salesReportWorkflow,
        worker: names.worker,
        exportName: "SalesReportWorkflow",
      }),
    },

    // Step 12: the CONSUMER side. The same Worker's queue() handler
    // (src/index.ts -> src/import-consumer.ts) receives the messages.
    triggers: [
      triggers.queue({
        name: names.orderImports,
        // Up to 10 messages (500 rows) per call: fewer round trips to Neon.
        maxBatchSize: 10,
        // Don't wait more than 5 s to fill a batch: a small import starts at once.
        maxBatchTimeout: 5,
        // At most 2 consumer calls at a time, so a big import can't flood Neon
        // with connections (book lesson 19.17).
        maxConcurrency: 2,
        // A message that keeps failing (Neon down) is tried 3 more times,
        // 30 s apart, then moved to the dead-letter queue instead of being lost.
        maxRetries: 3,
        retryDelay: 30,
        deadLetterQueue: names.orderImportsDlq,
      }),
      // The dead-letter queue has its own consumer: it marks every unsettled row
      // of its messages failed, so the import still FINISHES. With no consumer,
      // a dead-letter queue keeps messages 4 days, then deletes them, and the
      // import would wait forever.
      triggers.queue({ name: names.orderImportsDlq, maxBatchSize: 10, maxRetries: 3, retryDelay: 30 }),

      // Step 15: the events CONSUMER (src/event-consumer.ts), the same Worker.
      // A webhook that fails is retried 4 more times, 60 s apart (about the
      // Events spec's "3 to 5 attempts within 10 to 15 minutes"), then the
      // message goes to the dead-letter queue, whose consumer gives up on it
      // (marks it published and logs it). Polling still lists the event.
      triggers.queue({
        name: names.events,
        maxBatchSize: 10,
        maxBatchTimeout: 2,
        maxConcurrency: 2,
        maxRetries: 4,
        retryDelay: 60,
        deadLetterQueue: names.eventsDlq,
      }),
      triggers.queue({ name: names.eventsDlq, maxBatchSize: 10, maxRetries: 3, retryDelay: 30 }),
    ],
  },
  };
});
