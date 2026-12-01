-- 2612-DEV-958: an attendee moves their own place between online and in person.
-- Same row, so share credit and every stage timestamp stay. The caller talks to
-- Zoom around this function (lib/server/tickets/switch-mode.ts):
--   to online:    check only, then register in Zoom, then switch with the new ref and link;
--   to in person: switch (the seat is taken here, under the capacity lock), then cancel in Zoom.
--
-- ROLLBACK: DROP FUNCTION public.switch_admission_mode(uuid, text, text, text, text, boolean);

CREATE OR REPLACE FUNCTION public.switch_admission_mode(
  p_admission_id uuid,
  p_mode text,
  p_email text,
  p_zoom_ref text,
  p_join_link text,
  p_check_only boolean
)
 RETURNS ticket_admissions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_row public.ticket_admissions;
  v_event public.calendar_events;
  v_email text := nullif(lower(btrim(p_email)), '');
  v_online boolean;
  v_room boolean;
  v_no_zoom boolean;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Unauthorized'; END IF;
  IF p_mode IS NULL OR p_mode NOT IN ('online', 'in_person') THEN
    RAISE EXCEPTION 'invalid mode' USING ERRCODE = 'TK010';
  END IF;

  SELECT * INTO v_row FROM ticket_admissions WHERE id = p_admission_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'admission not found' USING ERRCODE = 'TK011'; END IF;
  -- Event first, then the row: the same lock order as ticket_admit.
  SELECT * INTO v_event FROM calendar_events WHERE id = v_row.event_id FOR UPDATE;
  SELECT * INTO v_row FROM ticket_admissions WHERE id = p_admission_id FOR UPDATE;

  -- A place someone holds, booked ahead, not yet used at the door, not a role.
  IF v_row.status NOT IN ('pending_zoom', 'active') OR v_row.admitted_via NOT IN ('registration', 'code', 'admin')
     OR v_row.checked_in_at IS NOT NULL OR v_row.mode = p_mode THEN
    RAISE EXCEPTION 'place cannot switch' USING ERRCODE = 'TK010';
  END IF;
  IF v_event.cancelled_at IS NOT NULL OR v_event.tickets_cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'session is cancelled' USING ERRCODE = 'TK003';
  END IF;
  IF now() >= v_event.start_time THEN
    RAISE EXCEPTION 'event has started' USING ERRCODE = 'TK006';
  END IF;

  -- The event must offer the mode (lib/server/tickets/flow.ts attendModes).
  v_online := v_event.source::text = 'zoom' OR v_event.zoom_event_ref IS NOT NULL OR coalesce(btrim(v_event.meeting_url), '') <> '';
  v_room := coalesce(btrim(v_event.location), '') <> '' OR v_event.in_person_capacity IS NOT NULL;
  IF (p_mode = 'online' AND NOT v_online) OR (p_mode = 'in_person' AND NOT v_room) THEN
    RAISE EXCEPTION 'event does not offer this mode' USING ERRCODE = 'TK010';
  END IF;

  IF p_mode = 'online' THEN
    v_email := coalesce(v_email, lower(btrim(v_row.attendee_email)));
    IF v_email IS NULL THEN RAISE EXCEPTION 'online needs an email' USING ERRCODE = 'TK010'; END IF;
    IF EXISTS (
      SELECT 1 FROM ticket_admissions t
      WHERE t.event_id = v_event.id AND t.id <> v_row.id AND t.mode = 'online'
        AND t.status IN ('pending_zoom', 'active') AND lower(t.attendee_email) = v_email
    ) THEN
      RAISE EXCEPTION 'online email already admitted' USING ERRCODE = 'TK009';
    END IF;
    IF v_event.online_capacity IS NOT NULL AND 1 + (
         SELECT count(*) FROM ticket_admissions
         WHERE event_id = v_event.id AND mode = 'online' AND status IN ('pending_zoom', 'active')
           AND admitted_via <> 'role'
       ) > v_event.online_capacity THEN
      RAISE EXCEPTION 'event is full' USING ERRCODE = 'TK008';
    END IF;
  ELSIF v_event.in_person_capacity IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('event-capacity:' || v_event.id::text));
    IF 1 + public.in_person_seats_taken(v_event.id, NULL) > v_event.in_person_capacity THEN
      RAISE EXCEPTION 'event is full' USING ERRCODE = 'TK008';
    END IF;
  END IF;

  IF p_check_only THEN RETURN NULL; END IF;

  v_no_zoom := v_event.source::text <> 'zoom' AND v_event.zoom_event_ref IS NULL;
  IF p_mode = 'online' AND NOT v_no_zoom AND (p_zoom_ref IS NULL OR p_join_link IS NULL) THEN
    RAISE EXCEPTION 'a Zoom event needs the registration' USING ERRCODE = 'TK010';
  END IF;

  IF p_mode = 'online' THEN
    UPDATE ticket_admissions SET
      mode = 'online',
      status = 'active',
      attendee_email = v_email,
      zoom_ref = CASE WHEN v_no_zoom THEN NULL ELSE p_zoom_ref END,
      zoom_join_link = CASE WHEN v_no_zoom THEN nullif(btrim(v_event.meeting_url), '') ELSE p_join_link END
    WHERE id = v_row.id
    RETURNING * INTO v_row;
  ELSE
    -- zoom_ref stays until the caller has cancelled it in Zoom; the link dies now.
    UPDATE ticket_admissions SET
      mode = 'in_person',
      status = 'active',
      zoom_join_link = NULL,
      device_token_hash = NULL,
      device_claimed_at = NULL
    WHERE id = v_row.id
    RETURNING * INTO v_row;
  END IF;
  RETURN v_row;
END $function$;

REVOKE ALL ON FUNCTION public.switch_admission_mode(uuid, text, text, text, text, boolean) FROM PUBLIC, anon, authenticated;
