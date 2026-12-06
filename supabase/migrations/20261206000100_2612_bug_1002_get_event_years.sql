-- 2612-DEV-1002: get_event_years() read public.v_roles_history, which
-- 20261130000000 (#873) dropped as unused. A LANGUAGE sql body is not a
-- tracked dependency, so the drop went through and /roles lost its year filter
-- (42P01 on every call). Read calendar_events directly, with the filter the
-- view had: not cancelled, and the event has role slots.
-- supabase/tests/function-bodies.sql now re-validates every SQL function body.

CREATE OR REPLACE FUNCTION public.get_event_years()
RETURNS TABLE(year int)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT DISTINCT EXTRACT(YEAR FROM e.start_time)::int AS year
  FROM public.calendar_events e
  WHERE e.start_time IS NOT NULL
    AND e.cancelled_at IS NULL
    AND EXISTS (SELECT 1 FROM public.event_role_slots s WHERE s.event_id = e.id)
  ORDER BY 1 DESC;
$$;

-- ROLLBACK: restores the broken pre-fix body (the view no longer exists).
-- CREATE OR REPLACE FUNCTION public.get_event_years()
-- RETURNS TABLE(year int) LANGUAGE sql STABLE SET search_path = public AS $$
--   SELECT DISTINCT EXTRACT(YEAR FROM start_time)::int AS year
--   FROM public.v_roles_history
--   WHERE start_time IS NOT NULL
--   ORDER BY 1 DESC;
-- $$;
