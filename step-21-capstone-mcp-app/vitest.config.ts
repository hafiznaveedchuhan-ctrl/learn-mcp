import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { randomBytes } from "node:crypto";
import { builtinModules } from "node:module";
const migrations = await readD1Migrations("./migrations");
export default defineConfig({
  resolve: { alias: { "zod/v4": "zod" } },
  plugins: [
    cloudflareTest({
      config: true,
      remoteBindings: false,
      miniflare: {
        hyperdrives: {
          HYPERDRIVE:
            "postgres://local:" +
            randomBytes(16).toString("hex") +
            "@127.0.0.1:45432/postgres",
        },
        compatibilityDate: "2026-12-04",
        bindings: {
          TEST_MIGRATIONS: migrations,
          BETTER_AUTH_SECRET: randomBytes(40).toString("hex"),
          REQUEST_STATE_KEY: randomBytes(40).toString("hex"),
          BETTER_AUTH_URL: "https://example.com",
        },
      },
    }),
  ],
  test: {
    globalSetup: ["./test/postgres.ts"],
    setupFiles: ["./test/apply.ts"],
    maxWorkers: 1,
    testTimeout: 60000,
    hookTimeout: 60000,
    deps: {
      optimizer: {
        ssr: {
          enabled: true,
          include: ["pg"],
          rolldownOptions: { external: [...builtinModules, /^node:/] },
        },
      },
    },
  },
});
