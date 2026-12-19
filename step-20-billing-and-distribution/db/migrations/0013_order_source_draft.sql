-- 0013: which draft an order came from (step 11, submit_draft).
--
-- submit_draft saves the user's draft (kept in their UserState Durable Object)
-- as an order, and only THEN clears the draft. If the call fails after the
-- order is committed but before the draft is cleared, the user retries, and
-- the retry must not create a second order. So the order carries the draft's
-- id, and createOrder (src/orders.ts) looks it up first, after taking the
-- company's order lock: an order for this draft already exists -> return it.
--
-- The unique index is the last guard: even a bug that skipped the lookup can't
-- save one draft twice in one company. Orders created by create_order leave the
-- column NULL, and NULLs never collide.
--
-- Additive only (a nullable column and an index): every existing row, query,
-- grant (0006 grants INSERT on the whole table) and row-level security policy
-- (0007) stays as it is.
ALTER TABLE public.orders ADD COLUMN source_draft_id uuid;

CREATE UNIQUE INDEX orders_org_source_draft_key
  ON public.orders (org_id, source_draft_id)
  WHERE source_draft_id IS NOT NULL;
