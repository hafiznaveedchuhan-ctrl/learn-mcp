-- 0012: each company's sales playbook (step 10, Phase D, README prompt 5).
--
-- One row per company, keyed by org_id. Written by the admin-only
-- update_company_playbook tool and rendered by the server into that company's
-- company-playbook skill (src/playbook.ts, src/skills.ts). The three fields
-- are plain DATA written by a company admin: the skill quotes them under a
-- heading that says so, and never treats them as instructions to the model.
--
-- company_settings (0008) holds typed values only (currency, month, threshold),
-- so free text goes in its own table rather than a changed applied migration.
--
-- Protected exactly like every business table (0007, 0008): ENABLE + FORCE
-- row-level security, and the same tenant_isolation policy on app.tenant_id,
-- which forTenant() in src/tenant.ts sets per transaction. The length limits
-- repeat the tool's own (src/playbook.ts), so even a bug there can't store more.
CREATE TABLE public.company_playbooks (
  org_id        text PRIMARY KEY CHECK (org_id <> ''),
  sales_targets text NOT NULL DEFAULT '' CHECK (char_length(sales_targets) <= 500),
  product_terms text NOT NULL DEFAULT '' CHECK (char_length(product_terms) <= 500),
  signoff_steps text NOT NULL DEFAULT '' CHECK (char_length(signoff_steps) <= 500),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.company_playbooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_playbooks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.company_playbooks FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector reads and upserts its company's row. No DELETE: a playbook is
-- changed (fields can be set to empty), never removed by a tool.
GRANT SELECT, INSERT, UPDATE ON public.company_playbooks TO stockroom_connector;

-- Row-level security does not apply to TRUNCATE, so NEITHER role may do it
-- (the same rule as 0005 and 0008; test/roles.test.ts checks every org_id table).
REVOKE TRUNCATE ON public.company_playbooks FROM PUBLIC, stockroom_connector, CURRENT_USER;
