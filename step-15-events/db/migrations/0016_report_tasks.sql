-- 0016: sales reports as MCP tasks (step 14).
--
-- Step 14 exposes the step 13 report Workflow through the MCP Tasks extension
-- (src/tasks.ts). A task can now cover any month range (generate_sales_report),
-- not just one calendar year, and a report over 12 months first waits for the
-- user's confirmation (task status input_required). So a run gets:
--   * period_start / period_end: the months it covers (end exclusive), at most
--     36 months. The fallback tool start_sales_report still covers one calendar
--     year; `year` stays as the period's first year, for the step 13 tools;
--   * estimated_orders: the size the confirmation states, counted before reading;
--   * status_message: the progress text tasks/get reports ("Reading orders: page 2 of 2");
--   * updated_at: when the run last changed (a task's lastUpdatedAt); every
--     stage UPDATE in src/queries.ts sets it;
--   * two new stages:
--       awaiting_confirmation  waiting for the user to confirm a large report;
--       cancelled              the user cancelled or declined it, nobody
--                              confirmed it in time, or the person who started
--                              it lost their membership while it waited.
--
-- Every stage change still names the stage it moves FROM (idempotent replays).
-- Row-level security, the policy and the grants are unchanged (0015).
-- Existing rows are kept: their period is filled from their year.

ALTER TABLE public.sales_reports
  ADD COLUMN period_start     date,
  ADD COLUMN period_end       date,
  ADD COLUMN estimated_orders int CHECK (estimated_orders IS NULL OR estimated_orders >= 0),
  ADD COLUMN status_message   text CHECK (char_length(status_message) <= 200),
  ADD COLUMN updated_at       timestamptz NOT NULL DEFAULT now();

UPDATE public.sales_reports
   SET period_start = make_date(year, 1, 1),
       period_end   = make_date(year + 1, 1, 1),
       updated_at   = coalesce(published_at, created_at)
 WHERE period_start IS NULL;

ALTER TABLE public.sales_reports
  ALTER COLUMN period_start SET NOT NULL,
  ALTER COLUMN period_end   SET NOT NULL,
  ADD CONSTRAINT sales_reports_period_months CHECK (
    extract(day FROM period_start) = 1
    AND extract(day FROM period_end) = 1
    AND period_end > period_start
    AND period_end <= (period_start + interval '36 months')::date
  );

ALTER TABLE public.sales_reports DROP CONSTRAINT sales_reports_stage_check;
ALTER TABLE public.sales_reports ADD CONSTRAINT sales_reports_stage_check
  CHECK (stage IN ('reading', 'awaiting_confirmation', 'awaiting_approval', 'published', 'refused', 'expired', 'cancelled'));
