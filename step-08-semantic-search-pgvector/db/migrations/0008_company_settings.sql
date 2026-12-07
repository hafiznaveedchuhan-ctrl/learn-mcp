-- 0008: per-company settings (step 07, README prompt 5).
--
-- One row per company, keyed by org_id. Read by get_company_settings (through
-- a short KV cache) and written by the admin-only update_company_settings.
-- A company with no row uses the defaults in src/settings.ts until an admin
-- saves its settings for the first time.
--
-- Protected exactly like the business tables (0007): ENABLE + FORCE row-level
-- security, and the same tenant_isolation policy on app.tenant_id, which
-- forTenant() in src/tenant.ts sets per transaction.
CREATE TABLE public.company_settings (
  org_id                  text PRIMARY KEY CHECK (org_id <> ''),
  currency                text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start_month smallint NOT NULL CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold         numeric(14, 2) NOT NULL CHECK (sales_threshold >= 0),
  updated_at              timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.company_settings FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector reads and upserts its company's row. No DELETE: a company's
-- settings are changed, never removed by a tool.
GRANT SELECT, INSERT, UPDATE ON public.company_settings TO stockroom_connector;

-- Row-level security does not apply to TRUNCATE, so NEITHER role may do it
-- (the same rule as 0005; test/roles.test.ts checks every org_id table).
REVOKE TRUNCATE ON public.company_settings FROM PUBLIC, stockroom_connector, CURRENT_USER;
