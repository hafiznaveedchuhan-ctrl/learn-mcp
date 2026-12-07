-- 0007: row-level security on EVERY table that has an org_id column
-- (book lessons 19.8 and 19.9).
--
-- From now on Postgres itself keeps each company's rows apart. Every query
-- sees, and may write, only the rows whose org_id equals the company set for
-- the current transaction:
--
--   SELECT set_config('app.tenant_id', '<org id>', true);   -- true = this transaction only
--
-- The Worker does that in ONE place, forTenant() in src/tenant.ts, with the
-- company from the verified token. The owner's scripts (seed, query) and the
-- test helpers set it the same way.
--
-- ENABLE turns the policies on. FORCE applies them to the table's OWNER too,
-- so no role we connect as skips them by accident (a role with BYPASSRLS still
-- would: the connector has none, see 0005 and test/roles.test.ts).
--
-- One policy per table, FOR ALL commands and TO PUBLIC (every role, not only
-- the connector):
--   USING       which existing rows a query may see, update or delete
--   WITH CHECK  which new or changed rows it may write
--
-- Fails closed: with no company set, current_setting(..., true) is NULL (or ''
-- on a pooled session after an earlier transaction-local setting ended). No
-- org_id is ever NULL or '', so the query sees no rows and may write none.

-- The five normalized business tables.
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.categories FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.products FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.customers FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.orders FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.order_items FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The staging tables: the flat spreadsheet (compare_designs reads it) and the
-- 1NF/2NF teaching tables (the connector has no privilege on those, but they
-- hold company rows too, so they get the same protection).
ALTER TABLE staging.flat_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.flat_sales FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON staging.flat_sales FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE staging.sales_1nf ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.sales_1nf FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON staging.sales_1nf FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE staging.orders_2nf ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.orders_2nf FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON staging.orders_2nf FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE staging.order_lines_2nf ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.order_lines_2nf FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON staging.order_lines_2nf FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
