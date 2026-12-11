-- 0005: the connector role, the ONLY role the Worker uses (through Hyperdrive).
--
-- Two roles, two jobs (book lessons 19.8 to 19.10):
--   owner (neondb_owner)          runs these migrations and the seed scripts.
--   connector (stockroom_connector) answers tool calls. It can read (and from
--                                 0006, write) business rows, and nothing else:
--                                 no schema changes, no TRUNCATE, no BYPASSRLS.
--
-- Why a SQL migration and not the Neon console: a role made in the console or
-- the API joins neon_superuser and gets BYPASSRLS, which skips every
-- row-level security policy (step 06, prompt 6). A role made here gets only
-- what this file grants. test/roles.test.ts fails if rolbypassrls is ever true.
--
-- No password here: this file is committed. Set it by hand on each branch in
-- the Neon SQL Editor (ALTER ROLE stockroom_connector WITH PASSWORD '...');
-- the tests set a random one per run (test/global-setup.ts).

-- A role belongs to the whole branch, not to one database or schema, so it
-- survives the test reset: create it only if it isn't there yet. If it exists
-- with powers it must never have, stop instead of quietly continuing.
DO $$
DECLARE
  existing pg_roles%ROWTYPE;
BEGIN
  SELECT * INTO existing FROM pg_roles WHERE rolname = 'stockroom_connector';
  IF NOT FOUND THEN
    CREATE ROLE stockroom_connector LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  ELSIF existing.rolbypassrls OR existing.rolsuper OR existing.rolcreaterole OR existing.rolcreatedb THEN
    RAISE EXCEPTION 'stockroom_connector already exists with BYPASSRLS, SUPERUSER, CREATEROLE or CREATEDB: drop it and rerun this migration';
  END IF;
END
$$;

-- Connect, and see the two schemas (USAGE lets it name the tables, nothing more).
DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO stockroom_connector', current_database());
END
$$;
GRANT USAGE ON SCHEMA public, staging TO stockroom_connector;

-- Read the business tables the tools use. staging.flat_sales is for
-- compare_designs (and describe_schema, whose information_schema query only
-- lists tables the role holds a privilege on). Writes come in 0006, for
-- create_order only. The 1NF/2NF teaching tables and schema_migrations get
-- nothing.
GRANT SELECT ON public.categories, public.products, public.customers, public.orders, public.order_items
  TO stockroom_connector;
GRANT SELECT ON staging.flat_sales TO stockroom_connector;

-- Row-level security does not apply to TRUNCATE, so NEITHER role may do it
-- (lesson 19.10). The owner holds it implicitly as the owner; revoke it too.
REVOKE TRUNCATE ON public.categories, public.products, public.customers, public.orders, public.order_items,
  staging.flat_sales, staging.sales_1nf, staging.orders_2nf, staging.order_lines_2nf
  FROM PUBLIC, stockroom_connector, CURRENT_USER;

-- The connector can't create anything (tables, views, functions) in either schema.
REVOKE CREATE ON SCHEMA public, staging FROM PUBLIC, stockroom_connector;
