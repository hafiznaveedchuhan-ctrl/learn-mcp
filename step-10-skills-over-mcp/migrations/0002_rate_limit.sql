-- Better Auth rate-limit counters (rateLimit: { storage: "database" } in src/auth.ts).
-- Kept in D1 so every copy of the Worker shares the same counters.
-- Copied from `npx auth generate` output; 0001 is unchanged.
create table "rateLimit" ("id" text not null primary key, "key" text not null unique, "count" integer not null, "lastRequest" bigint not null);
