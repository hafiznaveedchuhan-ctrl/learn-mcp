-- 0018: the audit log (step 16, SECURITY.md R12).
--
-- One row per call of a write or admin tool, whatever its outcome: who (the
-- verified user), in which company, which tool, what happened, and the
-- request id that ties the row to that request's log line. It answers "who
-- removed this member / cleared this draft / approved this report, and when",
-- and also shows refused attempts (a member trying admin tools, a confirmation
-- never given, a flood stopped by the rate limit).
--
-- What is NOT here, on purpose: no arguments, no email, no name, no text the
-- user typed, no token. The row is small and safe to show an auditor; the
-- business tables hold the details.
--
--   outcome  ok                      the tool finished without an error
--            refused                 a recoverable refusal (403, rate limit,
--                                    bad input, wrong confirmation, ...)
--            confirmation_requested  nothing written yet: the user was asked
--            error                   the tool threw
--
-- The connector may only SELECT and INSERT: an audit row can't be changed or
-- deleted from the Worker (no UPDATE, DELETE or TRUNCATE grant), so a bad
-- actor using the Worker can't erase their trail. org_id plus FORCED row-level
-- security, as on every business table (0007).
--
-- Additive only: existing tables, rows and policies stay as they are.

CREATE TABLE public.audit_log (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id      text NOT NULL CHECK (org_id <> ''),
  user_id     text NOT NULL CHECK (user_id <> '' AND char_length(user_id) <= 64),
  tool        text NOT NULL CHECK (tool ~ '^[a-z_]{1,64}$'),
  outcome     text NOT NULL CHECK (outcome IN ('ok', 'refused', 'confirmation_requested', 'error')),
  request_id  text NOT NULL CHECK (char_length(request_id) BETWEEN 1 AND 100),
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_org_at ON public.audit_log (org_id, at DESC);

ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.audit_log FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT ON public.audit_log TO stockroom_connector;
REVOKE UPDATE, DELETE, TRUNCATE ON public.audit_log FROM PUBLIC, stockroom_connector;
REVOKE TRUNCATE ON public.audit_log FROM CURRENT_USER;
