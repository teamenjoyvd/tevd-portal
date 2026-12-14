-- ROLLBACK:
--   DROP FUNCTION IF EXISTS public.series_place_history(text, text[]);
--   DROP INDEX IF EXISTS public.ticket_admissions_email_lower_idx;
-- ============================================================
-- [2612-DEV-1029] Returning people (ADR-024)
--
-- Every place the given people hold or held on the sessions of one series
-- (the Monday Business Preview), matched case-blind by email, so the admin
-- session view, My invites and the sharer's email can say "back again, 3rd
-- Monday". The counting is lib/bp-return.ts. Service role or admin only.
-- ============================================================

CREATE INDEX IF NOT EXISTS ticket_admissions_email_lower_idx
  ON public.ticket_admissions (lower(attendee_email)) WHERE attendee_email IS NOT NULL;

CREATE OR REPLACE FUNCTION public.series_place_history(p_series text, p_emails text[])
RETURNS TABLE (email text, event_id uuid, start_time timestamptz, status text, attended_online_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
#variable_conflict use_column
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;
  RETURN QUERY
    SELECT lower(a.attendee_email), a.event_id, e.start_time, a.status, a.attended_online_at
    FROM public.ticket_admissions a
    JOIN public.calendar_events e ON e.id = a.event_id
    WHERE e.series_key = p_series
      AND lower(a.attendee_email) IN (SELECT lower(btrim(x)) FROM unnest(p_emails) AS x);
END $$;
REVOKE ALL ON FUNCTION public.series_place_history(text, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.series_place_history(text, text[]) TO service_role, authenticated;
