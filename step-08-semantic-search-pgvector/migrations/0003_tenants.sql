-- 0003 (D1): which tier each company is on, and which Hyperdrive binding its
-- business data is reached through (step 07, TENANCY.md section 2).
--
-- Why D1 and not Neon: the server must know the tier BEFORE it can choose which
-- Neon database to connect to, and this row is read in the same per-request
-- query that re-checks membership and role (src/tenant.ts resolveTenant).
--
-- Every company gets a row when it is created (organizationHooks in
-- src/auth.ts), on the shared tier. A company WITHOUT a row is refused (403):
-- an unknown company is never quietly treated as shared.
-- No tool sets the tier; only an operator does (step 07, Phase D).
-- databaseBinding must also be on the allowlist in code (Phase D), so no value
-- stored here can make the Worker open any other binding.
create table "tenant" (
  "organizationId" text not null primary key references "organization" ("id") on delete cascade,
  "tier" text not null default 'shared' check ("tier" in ('shared', 'enterprise')),
  "databaseBinding" text not null default 'HYPERDRIVE',
  "createdAt" date not null default (datetime('now'))
);
