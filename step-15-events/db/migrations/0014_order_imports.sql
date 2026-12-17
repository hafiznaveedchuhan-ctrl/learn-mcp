-- 0014: bulk order imports (step 12, Cloudflare Queues).
--
-- bulk_import_orders records an import here, then puts its rows on a queue in
-- batches of 50. The Worker's queue consumer writes each row as one order. A
-- queue delivers AT LEAST once, so the consumer must be safe to repeat:
--
--   * Each imported order carries (source_import_id, source_import_row), and a
--     unique index makes a second copy of the same row impossible, even if a
--     bug skipped the lookup in src/orders.ts.
--   * A row that can't be written gets ONE row in import_row_errors (primary
--     key import + row number), written with ON CONFLICT DO NOTHING.
--   * Progress is COUNTED from those two tables, never kept in a counter that a
--     redelivered message could add to twice: done = orders of this import,
--     failed = its error rows, finished = done + failed = total_rows.
--
-- Both new tables carry org_id and get the same forced row-level security as
-- every business table (0007), so the consumer, which sets the company from
-- the message's tenant envelope through forTenant(), can only see and write
-- that company's rows. The connector may SELECT, INSERT and UPDATE (to mark an
-- import refused), never DELETE or TRUNCATE.
--
-- Additive only: existing rows, queries and policies stay as they are.

CREATE TABLE public.imports (
  import_id      uuid PRIMARY KEY,
  org_id         text NOT NULL CHECK (org_id <> ''),
  -- The user who started it: the consumer re-checks THIS user's membership
  -- and role before writing each batch (authority at run time).
  user_id        text NOT NULL CHECK (user_id <> ''),
  total_rows     int  NOT NULL CHECK (total_rows BETWEEN 1 AND 1000),
  -- running until done + failed = total_rows; refused stops it for good.
  status         text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'refused')),
  refused_reason text CHECK (char_length(refused_reason) <= 300),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX imports_org_created ON public.imports (org_id, created_at DESC);

ALTER TABLE public.imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.imports FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT, UPDATE ON public.imports TO stockroom_connector;
REVOKE TRUNCATE ON public.imports FROM PUBLIC, stockroom_connector, CURRENT_USER;

CREATE TABLE public.import_row_errors (
  org_id    text NOT NULL CHECK (org_id <> ''),
  import_id uuid NOT NULL REFERENCES public.imports (import_id),
  row_no    int  NOT NULL CHECK (row_no BETWEEN 1 AND 1000),
  reason    text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 300),
  PRIMARY KEY (import_id, row_no)
);
CREATE INDEX import_row_errors_org ON public.import_row_errors (org_id, import_id);

ALTER TABLE public.import_row_errors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_row_errors FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.import_row_errors FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT ON public.import_row_errors TO stockroom_connector;
REVOKE TRUNCATE ON public.import_row_errors FROM PUBLIC, stockroom_connector, CURRENT_USER;

-- Which import row an order came from. NULL for create_order and submit_draft.
ALTER TABLE public.orders ADD COLUMN source_import_id uuid;
ALTER TABLE public.orders ADD COLUMN source_import_row int;

CREATE UNIQUE INDEX orders_org_source_import_key
  ON public.orders (org_id, source_import_id, source_import_row)
  WHERE source_import_id IS NOT NULL;
