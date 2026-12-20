create table "tenant" (
  "organizationId" text not null primary key references "organization" ("id") on delete cascade,
  "tier" text not null default 'shared' check ("tier" in ('shared')),
  "databaseBinding" text not null default 'HYPERDRIVE',
  "createdAt" date not null default (datetime('now'))
);
