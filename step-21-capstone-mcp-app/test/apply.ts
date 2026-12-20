import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// Creates Better Auth's tables in the test D1 database. Already-applied
// migrations are skipped, so running this for every test file is safe.
await applyD1Migrations(
  env.AUTH_DB,
  (
    env as unknown as {
      TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
    }
  ).TEST_MIGRATIONS,
);
