-- 0015: year-end sales reports built by a Cloudflare Workflow (step 13).
--
-- start_sales_report records a run here (stage 'reading') and starts one
-- Workflow instance with the same id. The Workflow reads the year's orders in
-- pages, saves the summary (stage 'awaiting_approval'), waits for an admin's
-- approval event, re-checks everyone's rights, and then publishes.
--
-- Every Workflow step can run more than once (a retry, or a replay after a
-- crash or redeploy), so every write here is idempotent:
--   * the run row is inserted with ON CONFLICT (run_id) DO NOTHING;
--   * each stage change names the stage it moves FROM, so a repeat matches no
--     row and changes nothing (a published report can never be "re-saved");
--   * pages_read only grows (GREATEST), so a replayed page can't move it back.
--
-- org_id plus forced row-level security, as on every business table (0007):
-- the tools and the Workflow set the company per transaction with forTenant(),
-- so another company's run is invisible, not just filtered. The connector may
-- SELECT, INSERT and UPDATE, never DELETE or TRUNCATE.
--
-- Additive only: existing tables, rows and policies stay as they are.

CREATE TABLE public.sales_reports (
  run_id         uuid PRIMARY KEY,           -- the Workflow instance id
  org_id         text NOT NULL CHECK (org_id <> ''),
  -- The person who started it: the Workflow re-checks THEIR membership before
  -- it saves and before it publishes (authority at run time).
  user_id        text NOT NULL CHECK (user_id <> ''),
  year           int  NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  stage          text NOT NULL DEFAULT 'reading'
                 CHECK (stage IN ('reading', 'awaiting_approval', 'published', 'refused', 'expired')),
  pages_read     int  NOT NULL DEFAULT 0 CHECK (pages_read >= 0),
  -- The finished summary (totals, by month, top products and customers): small.
  summary        jsonb CHECK (summary IS NULL OR pg_column_size(summary) <= 16384),
  approved_by    text,
  refused_reason text CHECK (char_length(refused_reason) <= 300),
  created_at     timestamptz NOT NULL DEFAULT now(),
  published_at   timestamptz
);
CREATE INDEX sales_reports_org_created ON public.sales_reports (org_id, created_at DESC);

ALTER TABLE public.sales_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_reports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.sales_reports FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT, UPDATE ON public.sales_reports TO stockroom_connector;
REVOKE TRUNCATE ON public.sales_reports FROM PUBLIC, stockroom_connector, CURRENT_USER;
