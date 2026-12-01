-- ROLLBACK:
--   SELECT cron.unschedule('zoom-unmatched-purge');
--   DROP FUNCTION public.resolve_unmatched_participant(uuid, text, uuid, uuid);
--   DROP TABLE public.zoom_unmatched_participants;
-- ============================================================
-- [2612-DEV-936] Unmatched Zoom participants (ADR-022 §7d, roadmap R7d)
--
-- After a session, journey-finalize settles each admission's minutes from
-- Zoom's participants report. Report rows no admission claims (by registrant
-- or email) were dropped, so attendance undercounted: someone who joined under
-- another address, a forwarded link. They are kept here, one row per person
-- (email, else display name), and the event hub lists them. An admin:
--   * attaches one to a person: the minutes are added to that admission;
--   * marks a walk-in: counted as present, no admission;
--   * ignores it (a host, a test join).
--
-- Personal data, so: admin-only reads (Pattern A), written only by the service
-- role, cleared by anonymisePerson, and deleted 90 days after the event.
-- New table and function only: nothing deployed reads or writes them.
-- ============================================================

CREATE TABLE public.zoom_unmatched_participants (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id     uuid NOT NULL REFERENCES public.calendar_events(id) ON DELETE CASCADE,
  -- 'email:<lowercased>' or 'name:<lowercased>': one row per person per event.
  person_key   text NOT NULL,
  name         text NOT NULL,
  email        text,
  minutes      integer NOT NULL CHECK (minutes >= 0),
  status       text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'attached', 'walk_in', 'ignored')),
  admission_id uuid REFERENCES public.ticket_admissions(id) ON DELETE SET NULL,
  resolved_by  uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  resolved_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (event_id, person_key),
  CHECK ((status = 'new') = (resolved_at IS NULL))
);
CREATE INDEX zoom_unmatched_participants_email_idx ON public.zoom_unmatched_participants (lower(email));

ALTER TABLE public.zoom_unmatched_participants ENABLE ROW LEVEL SECURITY;

CREATE POLICY zoom_unmatched_participants_admin_select ON public.zoom_unmatched_participants
  FOR SELECT TO authenticated USING (is_admin());

REVOKE ALL ON public.zoom_unmatched_participants FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.zoom_unmatched_participants TO authenticated;

-- One admin decision, once. Attaching adds the minutes to an admission of the
-- same event and marks it as in the meeting if nothing had.
CREATE FUNCTION public.resolve_unmatched_participant(
  p_id uuid, p_action text, p_admission_id uuid, p_actor uuid
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_row public.zoom_unmatched_participants;
  v_adm public.ticket_admissions;
  v_start timestamptz;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Unauthorized'; END IF;
  IF p_action IS NULL OR p_action NOT IN ('attach', 'walk_in', 'ignore') THEN
    RAISE EXCEPTION 'unknown action %', p_action;
  END IF;

  SELECT * INTO v_row FROM zoom_unmatched_participants WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF v_row.status IS DISTINCT FROM 'new' THEN RETURN 'already_resolved'; END IF;

  IF p_action = 'attach' THEN
    SELECT * INTO v_adm FROM ticket_admissions WHERE id = p_admission_id FOR UPDATE;
    IF NOT FOUND OR v_adm.event_id IS DISTINCT FROM v_row.event_id THEN RETURN 'wrong_event'; END IF;
    SELECT start_time INTO v_start FROM calendar_events WHERE id = v_row.event_id;
    UPDATE ticket_admissions
       SET participated_minutes = coalesce(participated_minutes, 0) + v_row.minutes,
           attended_online_at   = coalesce(attended_online_at, v_start)
     WHERE id = v_adm.id;
    UPDATE zoom_unmatched_participants
       SET status = 'attached', admission_id = v_adm.id, resolved_by = p_actor, resolved_at = now()
     WHERE id = p_id;
    RETURN 'attached';
  END IF;

  UPDATE zoom_unmatched_participants
     SET status = CASE p_action WHEN 'walk_in' THEN 'walk_in' ELSE 'ignored' END,
         resolved_by = p_actor, resolved_at = now()
   WHERE id = p_id;
  RETURN CASE p_action WHEN 'walk_in' THEN 'walk_in' ELSE 'ignored' END;
END $$;
REVOKE EXECUTE ON FUNCTION public.resolve_unmatched_participant(uuid, text, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_unmatched_participant(uuid, text, uuid, uuid) TO service_role;

-- Retention: 90 days after the event.
SELECT cron.schedule(
  'zoom-unmatched-purge',
  '45 3 * * *',
  $$ DELETE FROM public.zoom_unmatched_participants u
       USING public.calendar_events e
      WHERE e.id = u.event_id AND e.end_time < now() - interval '90 days' $$
);
