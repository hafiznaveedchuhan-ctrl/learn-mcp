-- 0019: billing (step 20). Each company's plan, the Stripe Checkout sessions
-- the server opened for it, and the Stripe events already processed.
--
-- Where billing lives: in the SHARED database (neondb) for every company,
-- enterprise ones included, because a plan is Stockroom's own record about the
-- customer, not the customer's business data. migrate-all runs every migration
-- on every tenant database, so the enterprise database gets these tables too,
-- empty and unused: src/tenant.ts forBilling() always opens the shared one.
--
-- company_plans      one row per company that ever started a checkout. No row
--                    means the Free plan. plan_changed_at is the Stripe event
--                    time of the last change, so an OLDER event that arrives
--                    late is ignored (Stripe does not deliver in order).
-- checkout_sessions  every Checkout session the server created, recorded
--                    against the signed-in company that asked for it. The
--                    webhook finds the company HERE, never from the event's
--                    metadata or anything else the client could have set.
-- stripe_events      the ids of events already processed, so a repeated
--                    delivery changes nothing (Stripe delivers at least once).
--
-- company_plans and checkout_sessions carry org_id with FORCED row-level
-- security, like every business table (0007). The webhook arrives with no
-- signed-in user, so no company is set and RLS hides every row. Two narrow
-- SECURITY DEFINER functions answer exactly one question each ("which company
-- owns this session / subscription?") and return only that company id; the
-- webhook then sets the tenant through forBilling() before it reads or
-- changes anything. They run as the owner (neondb_owner has BYPASSRLS on
-- Neon), take one id, and return one text value or NULL.
--
-- Additive only: existing tables, rows and policies stay as they are.

CREATE TABLE public.company_plans (
  org_id                  text PRIMARY KEY CHECK (org_id <> ''),
  plan                    text NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'team', 'business')),
  status                  text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'past_due', 'canceled')),
  stripe_customer_id      text CHECK (stripe_customer_id ~ '^cus_[A-Za-z0-9_]{1,64}$'),
  stripe_subscription_id  text UNIQUE CHECK (stripe_subscription_id ~ '^sub_[A-Za-z0-9_]{1,64}$'),
  plan_changed_at         timestamptz NOT NULL DEFAULT 'epoch',
  updated_at              timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.checkout_sessions (
  session_id  text PRIMARY KEY CHECK (session_id ~ '^cs_[A-Za-z0-9_]{1,200}$'),
  org_id      text NOT NULL CHECK (org_id <> ''),
  plan        text NOT NULL CHECK (plan IN ('team', 'business')),
  created_by  text NOT NULL CHECK (created_by <> '' AND char_length(created_by) <= 64),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX checkout_sessions_org ON public.checkout_sessions (org_id, created_at DESC);

CREATE TABLE public.stripe_events (
  event_id     text PRIMARY KEY CHECK (event_id ~ '^evt_[A-Za-z0-9_]{1,200}$'),
  type         text NOT NULL CHECK (char_length(type) BETWEEN 1 AND 100),
  received_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.company_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_plans FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.company_plans FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.checkout_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.checkout_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.checkout_sessions FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- stripe_events holds no company data (an event id and its type), so it needs
-- no tenant policy; the connector may only add rows and look them up.
GRANT SELECT, INSERT, UPDATE ON public.company_plans TO stockroom_connector;
GRANT SELECT, INSERT ON public.checkout_sessions TO stockroom_connector;
GRANT SELECT, INSERT ON public.stripe_events TO stockroom_connector;
REVOKE DELETE, TRUNCATE ON public.company_plans, public.checkout_sessions, public.stripe_events FROM PUBLIC, stockroom_connector;
-- Row-level security does not apply to TRUNCATE, so the owner may not do it either (as in 0005 and 0008).
REVOKE TRUNCATE ON public.company_plans, public.checkout_sessions, public.stripe_events FROM CURRENT_USER;

-- The two narrow lookups. SET search_path so no object in another schema can
-- stand in for these tables; STABLE because they only read.
CREATE FUNCTION public.billing_org_for_session(p_session_id text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT org_id FROM public.checkout_sessions WHERE session_id = p_session_id $$;

CREATE FUNCTION public.billing_org_for_subscription(p_subscription_id text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT org_id FROM public.company_plans WHERE stripe_subscription_id = p_subscription_id $$;

REVOKE ALL ON FUNCTION public.billing_org_for_session(text), public.billing_org_for_subscription(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.billing_org_for_session(text), public.billing_org_for_subscription(text) TO stockroom_connector;
