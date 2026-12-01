-- ROLLBACK: DROP FUNCTION IF EXISTS public.attendance_stats(timestamptz, timestamptz);
--           DROP FUNCTION IF EXISTS public.sharer_stats(timestamptz, timestamptz);
--           DROP FUNCTION IF EXISTS public.prepaid_pack_cents();
--           DROP FUNCTION IF EXISTS private.link_visitors(uuid);
-- ============================================================
-- [2612-DEV-940] Statistics for /admin/stats (plan section 9, roadmap R9)
--
-- Every number comes from private.journey_rows_all, the view every screen's
-- stages come from (2612-DEV-937), and share_link_visits. One row per event;
-- the page groups those rows by series and by week, so a week's total is
-- always the sum of its events.
--
--   registered    places still in play (not cancelled, revoked or waiting)
--   in_meeting    of those, reached the meeting (or were checked in)
--   participated  of those, reached the participation threshold
--   no_show       registered, never in the meeting, event over (NULL before)
--   revenue_cents what the event's places earned (net of refunds; a pack
--                 entry earns price / entries, decision 01.12)
--   link_visitors unique visitors over the event's invite links, counted as
--                 lib/journey countVisits does
--
-- service_role only, like journey_rows; /api/admin/stats checks the caller is
-- an admin before it calls these.
-- ============================================================

-- Unique visitors on one link: a guest once a day, a member once, a rolled-up
-- day as many as it kept (2612-DEV-938).
CREATE OR REPLACE FUNCTION private.link_visitors(p_link_id uuid)
RETURNS integer
LANGUAGE sql STABLE
SET search_path = public
AS $$
  SELECT (SELECT COUNT(DISTINCT COALESCE('p:' || v.profile_id::text, v.visit_day::text || ':' || v.visitor_hash))
            FROM public.share_link_visits v WHERE v.link_id = p_link_id AND v.visitor_hash <> 'day')::integer
       + COALESCE((SELECT SUM(v.visitors) FROM public.share_link_visits v WHERE v.link_id = p_link_id AND v.visitor_hash = 'day'), 0)::integer
$$;
REVOKE ALL ON FUNCTION private.link_visitors(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.attendance_stats(p_from timestamptz, p_to timestamptz)
RETURNS TABLE(
  event_id      uuid,
  title         text,
  start_time    timestamptz,
  series_key    text,
  week_start    date,
  cancelled     boolean,
  registered    integer,
  online        integer,
  in_person     integer,
  in_meeting    integer,
  participated  integer,
  no_show       integer,
  waitlisted    integer,
  dropped       integer,
  revenue_cents numeric,
  link_visitors integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'attendance_stats is service_role only';
  END IF;
  RETURN QUERY
  WITH ev AS (
    SELECT e.id, e.title, e.start_time, e.end_time, e.series_key, e.cancelled_at
    FROM public.calendar_events e
    WHERE e.start_time >= p_from AND e.start_time < p_to
      AND (EXISTS (SELECT 1 FROM public.ticket_admissions a WHERE a.event_id = e.id)
           OR EXISTS (SELECT 1 FROM public.event_share_links l WHERE l.event_id = e.id))
  ),
  j AS (
    SELECT r.event_id, r.mode, r.stage, r.exit, r.revenue_cents,
           (r.exit IS NULL OR r.exit NOT IN ('cancelled', 'revoked', 'waitlisted')) AS live
    FROM private.journey_rows_all r
    WHERE r.event_id IN (SELECT id FROM ev)
  )
  SELECT
    ev.id,
    ev.title,
    ev.start_time,
    ev.series_key,
    date_trunc('week', ev.start_time AT TIME ZONE 'Europe/Sofia')::date,
    ev.cancelled_at IS NOT NULL,
    COUNT(j.*) FILTER (WHERE j.live)::integer,
    COUNT(j.*) FILTER (WHERE j.live AND j.mode = 'online')::integer,
    COUNT(j.*) FILTER (WHERE j.live AND j.mode = 'in_person')::integer,
    COUNT(j.*) FILTER (WHERE j.live AND j.stage IN ('in_meeting', 'participated'))::integer,
    COUNT(j.*) FILTER (WHERE j.live AND j.stage = 'participated')::integer,
    CASE WHEN ev.end_time < now() AND ev.cancelled_at IS NULL
         THEN COUNT(j.*) FILTER (WHERE j.live AND j.stage NOT IN ('in_meeting', 'participated'))::integer END,
    COUNT(j.*) FILTER (WHERE j.exit = 'waitlisted')::integer,
    COUNT(j.*) FILTER (WHERE j.exit IN ('cancelled', 'revoked'))::integer,
    COALESCE(SUM(j.revenue_cents), 0),
    COALESCE((SELECT SUM(private.link_visitors(l.id)) FROM public.event_share_links l WHERE l.event_id = ev.id), 0)::integer
  FROM ev
  LEFT JOIN j ON j.event_id = ev.id
  GROUP BY ev.id, ev.title, ev.start_time, ev.end_time, ev.series_key, ev.cancelled_at
  ORDER BY ev.start_time;
END;
$$;

-- The sharer leaderboard: every link for an event in the window, per sharer.
CREATE OR REPLACE FUNCTION public.sharer_stats(p_from timestamptz, p_to timestamptz)
RETURNS TABLE(
  profile_id    uuid,
  name          text,
  links         integer,
  visitors      integer,
  registered    integer,
  in_meeting    integer,
  participated  integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'sharer_stats is service_role only';
  END IF;
  RETURN QUERY
  WITH lk AS (
    SELECT l.id, l.profile_id
    FROM public.event_share_links l
    JOIN public.calendar_events e ON e.id = l.event_id
    WHERE e.start_time >= p_from AND e.start_time < p_to
  ),
  per_link AS (
    SELECT lk.id, lk.profile_id, private.link_visitors(lk.id) AS visitors,
      (SELECT COUNT(*) FROM private.journey_rows_all r
        WHERE r.share_link_id = lk.id AND (r.exit IS NULL OR r.exit NOT IN ('cancelled', 'revoked', 'waitlisted'))) AS registered,
      (SELECT COUNT(*) FROM private.journey_rows_all r
        WHERE r.share_link_id = lk.id AND (r.exit IS NULL OR r.exit NOT IN ('cancelled', 'revoked', 'waitlisted'))
          AND r.stage IN ('in_meeting', 'participated')) AS in_meeting,
      (SELECT COUNT(*) FROM private.journey_rows_all r
        WHERE r.share_link_id = lk.id AND (r.exit IS NULL OR r.exit NOT IN ('cancelled', 'revoked', 'waitlisted'))
          AND r.stage = 'participated') AS participated
    FROM lk
  )
  SELECT p.id,
         NULLIF(TRIM(COALESCE(p.first_name, '') || ' ' || COALESCE(p.last_name, '')), ''),
         COUNT(*)::integer, SUM(pl.visitors)::integer, SUM(pl.registered)::integer,
         SUM(pl.in_meeting)::integer, SUM(pl.participated)::integer
  FROM per_link pl
  JOIN public.profiles p ON p.id = pl.profile_id
  GROUP BY p.id, p.first_name, p.last_name
  ORDER BY SUM(pl.participated) DESC, SUM(pl.registered) DESC, SUM(pl.visitors) DESC;
END;
$$;

-- Paid for, not yet earned: what the unused entries of paid packs still hold
-- (net of refunds, less what the entries already used earned). Not tied to a
-- window: an entry is prepaid until it is used.
CREATE OR REPLACE FUNCTION public.prepaid_pack_cents()
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'prepaid_pack_cents is service_role only';
  END IF;
  RETURN COALESCE((
    SELECT SUM((o.total_cents - o.refunded_cents) - COALESCE(used.earned, 0))
    FROM public.ticket_orders o
    JOIN public.ticket_products pr ON pr.id = o.product_id
    LEFT JOIN (SELECT r.order_id, SUM(r.revenue_cents) AS earned FROM private.journey_rows_all r GROUP BY r.order_id) used
      ON used.order_id = o.id
    WHERE o.status = 'paid' AND pr.kind = 'pack'
  ), 0);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.attendance_stats(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.sharer_stats(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.prepaid_pack_cents() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.attendance_stats(timestamptz, timestamptz) TO service_role;
GRANT  EXECUTE ON FUNCTION public.sharer_stats(timestamptz, timestamptz) TO service_role;
GRANT  EXECUTE ON FUNCTION public.prepaid_pack_cents() TO service_role;
