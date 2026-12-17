-- 0017: the event outbox and the subscriber directory (step 15, MCP Events).
--
-- event_outbox: the TRANSACTIONAL OUTBOX. create_order and submit_draft write
-- the order AND its event row in ONE transaction (forTenant). So:
--   * a rolled-back order leaves no event (the row is rolled back with it);
--   * a committed order always has its event, even if publishing to the queue
--     fails afterwards: the row stays unpublished (published_at IS NULL) and is
--     queued again later (src/outbox.ts, requeueStale).
-- Poll delivery (events/poll) and the list_recent_events fallback read this
-- table directly, ordered by seq, so they never depend on the queue at all.
--
--   seq          the order events happened in this database: the poll cursor.
--                An identity column, so the connector needs no sequence grant (0006).
--   event_id     the event's unique ID (MCP Events "eventId"): a client that
--                receives it twice ignores the copy.
--   dedupe_key   what makes an event happen only once:
--                  order.created            -> the order number
--                  sales.threshold_reached  -> the month (YYYY-MM): ONE alert per
--                                              month, however many orders follow
--                UNIQUE (org_id, name, dedupe_key) + ON CONFLICT DO NOTHING.
--   data         the small payload (src/events.ts): IDs and numbers, never an
--                email, address or order lines. Size-capped.
--
-- event_subscribers: WHO in this company has a webhook subscription, so a
-- company-wide event can find every subscriber. The webhook URL and its secret
-- are NOT here: they live only in that user's UserState Durable Object
-- (org:<orgId>:user:<userId>), next to their delivery record.
--
-- Both tables: org_id plus FORCED row-level security, as on every business
-- table (0007). The connector may SELECT, INSERT and UPDATE the outbox, never
-- DELETE or TRUNCATE it (an event is history). Subscribers may be DELETEd
-- (unsubscribe, or a member who has left).
--
-- Additive only: existing tables, rows and policies stay as they are.

CREATE TABLE public.event_outbox (
  seq          bigint GENERATED ALWAYS AS IDENTITY,
  event_id     uuid PRIMARY KEY,
  org_id       text NOT NULL CHECK (org_id <> ''),
  name         text NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  dedupe_key   text NOT NULL CHECK (dedupe_key <> '' AND char_length(dedupe_key) <= 100),
  data         jsonb NOT NULL CHECK (pg_column_size(data) <= 2048),
  -- Who caused it (the user whose call committed it), for the queue envelope
  -- and the audit trail. Never sent to subscribers.
  caused_by    text NOT NULL CHECK (caused_by <> ''),
  created_at   timestamptz NOT NULL DEFAULT now(),
  -- Set when the event was last handed to the queue, and when the consumer
  -- finished delivering it to every webhook subscriber.
  queued_at    timestamptz,
  published_at timestamptz,
  UNIQUE (org_id, name, dedupe_key),
  UNIQUE (seq)
);
CREATE INDEX event_outbox_org_seq ON public.event_outbox (org_id, seq);
CREATE INDEX event_outbox_unpublished ON public.event_outbox (org_id, created_at) WHERE published_at IS NULL;

ALTER TABLE public.event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.event_outbox FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT, UPDATE ON public.event_outbox TO stockroom_connector;
REVOKE TRUNCATE ON public.event_outbox FROM PUBLIC, stockroom_connector, CURRENT_USER;

CREATE TABLE public.event_subscribers (
  org_id          text NOT NULL CHECK (org_id <> ''),
  -- The MCP Events subscription id (deterministic, src/events-ext.ts).
  subscription_id text NOT NULL CHECK (char_length(subscription_id) BETWEEN 1 AND 100),
  user_id         text NOT NULL CHECK (user_id <> ''),
  name            text NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, subscription_id)
);
CREATE INDEX event_subscribers_org_name ON public.event_subscribers (org_id, name);

ALTER TABLE public.event_subscribers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_subscribers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.event_subscribers FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT, DELETE ON public.event_subscribers TO stockroom_connector;
REVOKE TRUNCATE ON public.event_subscribers FROM PUBLIC, stockroom_connector, CURRENT_USER;
