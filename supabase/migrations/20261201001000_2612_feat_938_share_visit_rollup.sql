-- ROLLBACK: SELECT cron.unschedule('share-visits-rollup');
--           DROP FUNCTION IF EXISTS private.rollup_share_link_visits(date);
--           ALTER TABLE public.share_link_visits DROP COLUMN IF EXISTS visitors;
--           (rows already rolled up stay as one 'day' row per link and day)
-- ============================================================
-- [2612-DEV-938] Invite-link visits older than 13 months shrink to daily counts
-- (ADR-022 §7, privacy and retention; roadmap R7c)
--
-- A visit row is one link, Sofia day and visitor (a daily hash, or a member's
-- profile). After 13 months the per-visitor rows of each link and day become
-- one row: visitor_hash 'day', no profile, opens summed, and the new column
-- `visitors` holding how many distinct visitors that day had. Readers count a
-- 'day' row as its `visitors` (lib/journey countVisits). Every other row has
-- visitors = 1, the default, so deployed code that ignores the column still
-- counts live rows exactly as before.
--
-- A member seen on two old days counts on both once rolled up; that is the
-- price of forgetting who they were.
-- ============================================================

ALTER TABLE public.share_link_visits
  ADD COLUMN IF NOT EXISTS visitors integer NOT NULL DEFAULT 1 CHECK (visitors > 0);

COMMENT ON COLUMN public.share_link_visits.visitors IS
  'Distinct visitors this row stands for: 1, or a whole day''s count once visitor_hash = ''day'' (2612-DEV-938).';

CREATE OR REPLACE FUNCTION private.rollup_share_link_visits(p_before date DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_before date := COALESCE(p_before, ((now() AT TIME ZONE 'Europe/Sofia')::date - interval '13 months')::date);
  v_rows   integer;
BEGIN
  WITH gone AS (
    DELETE FROM public.share_link_visits v
    WHERE v.visit_day < v_before AND v.visitor_hash <> 'day'
    RETURNING v.link_id, v.visit_day, v.owner_id, v.opens, v.first_seen, v.last_seen,
              COALESCE('p:' || v.profile_id::text, v.visitor_hash) AS who
  ),
  daily AS (
    SELECT link_id, visit_day, owner_id, SUM(opens)::integer AS opens, COUNT(DISTINCT who)::integer AS visitors,
           MIN(first_seen) AS first_seen, MAX(last_seen) AS last_seen
    FROM gone
    GROUP BY link_id, visit_day, owner_id
  )
  INSERT INTO public.share_link_visits AS v (link_id, visit_day, visitor_hash, owner_id, profile_id, opens, visitors, first_seen, last_seen)
  SELECT link_id, visit_day, 'day', owner_id, NULL, opens, visitors, first_seen, last_seen FROM daily
  ON CONFLICT (link_id, visit_day, visitor_hash)
  DO UPDATE SET opens = v.opens + EXCLUDED.opens, visitors = v.visitors + EXCLUDED.visitors,
                first_seen = LEAST(v.first_seen, EXCLUDED.first_seen), last_seen = GREATEST(v.last_seen, EXCLUDED.last_seen);
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows;
END;
$$;

REVOKE ALL ON FUNCTION private.rollup_share_link_visits(date) FROM PUBLIC, anon, authenticated;

-- Daily, before the 03:15 Zoom import.
SELECT cron.schedule('share-visits-rollup', '5 3 * * *', $$ SELECT private.rollup_share_link_visits() $$);
