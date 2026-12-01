-- ROLLBACK: not reversible in place: the dropped rows are gone (guest_registrations
--           has been frozen and unread since 2612-DEV-934; waiting_list was empty).
--           To restore the schema, re-run the CREATE statements for each object from
--           the migrations that introduced it (git log -S'<name>' supabase/migrations)
--           and the previous function bodies from 20261201000700_2612_feat_934_freeze_guest_registrations.sql
--           and 20261201000500_2612_feat_926_writers_to_admissions.sql.
-- ============================================================
-- [2612-DEV-948] Drop guest_registrations and what only it used (roadmap R10, part 2)
--
-- Every registration has been a ticket admission since 2612-DEV-926; the old
-- table was frozen in 2612-DEV-934 and its last readers were removed in
-- 2612-DEV-946. This drops:
--   * guest_registrations, with its triggers and trigger functions
--     (reminder scheduling, capacity, freeze);
--   * the foreign keys from notification_queue / notification_delivery_log
--     .registration_id. The columns themselves stay, always NULL, until the
--     deployed app and edge function stop writing them (next PR);
--   * calendar_events.guest_capacity (copied into in_person_capacity by
--     2612-DEV-946) and event_share_links.click_count (opens come from
--     share_link_visits since 2612-DEV-921);
--   * get_event_registrations_for_viewer, increment_share_link_click and
--     admin_delete_event_with_registrations, which nothing calls;
--   * the unused waiting_list table and the unused view public.v_member_history.
-- Functions that still read the old table are rewritten first, same signatures.
-- ============================================================

-- Reminders: re-enabling schedules admissions only.
CREATE OR REPLACE FUNCTION public.fn_reschedule_guest_reminders()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_adm RECORD;
BEGIN
  IF NEW.reminders_enabled = false THEN
    DELETE FROM public.notification_queue
    WHERE event_id = NEW.id AND status IN ('pending', 'failed');
  ELSIF (OLD.reminders_enabled = false OR OLD.reminders_enabled IS NULL) AND NEW.reminders_enabled = true THEN
    FOR v_adm IN
      SELECT id FROM public.ticket_admissions WHERE event_id = NEW.id AND status IN ('pending_zoom', 'active')
    LOOP
      PERFORM public.fn_schedule_admission_reminders_record(v_adm.id, NEW.start_time, NEW.title);
    END LOOP;
  ELSIF NEW.start_time IS DISTINCT FROM OLD.start_time OR NEW.title IS DISTINCT FROM OLD.title THEN
    UPDATE public.notification_queue
    SET send_at = (
          CASE
            WHEN type = 'event_reminder_1h'::public.notification_queue_type THEN NEW.start_time - INTERVAL '1 hour'
            WHEN type = 'event_reminder_15m'::public.notification_queue_type THEN NEW.start_time - INTERVAL '15 minutes'
          END
        ),
        payload = jsonb_set(payload, '{event_title}', to_jsonb(NEW.title))
    WHERE event_id = NEW.id
      AND status IN ('pending', 'failed');
  END IF;
  RETURN NEW;
END $function$;

-- Seats: active non-role in-person admissions only. p_exclude_registration is kept so
-- the signature (and every caller) is unchanged; it no longer means anything.
CREATE OR REPLACE FUNCTION public.in_person_seats_taken(p_event_id uuid, p_exclude_registration uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT (
    SELECT count(*) FROM ticket_admissions a
    WHERE a.event_id = p_event_id AND a.mode = 'in_person'
      AND a.status IN ('pending_zoom', 'active') AND a.admitted_via <> 'role'
  )::integer
$function$;

-- Attachments: same columns; guests is always 0.
CREATE OR REPLACE FUNCTION public.event_attachments(p_event_id uuid)
 RETURNS TABLE(guests integer, role_holders integer, ticket_rows integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_event public.calendar_events;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Unauthorized'; END IF;
  SELECT * INTO v_event FROM calendar_events WHERE id = p_event_id;
  RETURN QUERY SELECT
    0::integer,  -- guests: the old registrations table is gone; places count in ticket_rows
    (SELECT count(*)::integer FROM event_role_requests
       WHERE event_id = p_event_id AND cancelled_at IS NULL AND status IN ('pending', 'approved')),
    (SELECT count(*)::integer FROM ticket_products WHERE event_id = p_event_id)
      + (SELECT count(*)::integer FROM ticket_orders WHERE door_event_id = p_event_id)
      + (SELECT count(*)::integer FROM ticket_admissions WHERE event_id = p_event_id)
      + (SELECT count(*)::integer FROM ticket_passes p JOIN ticket_products t ON t.id = p.product_id
           WHERE v_event.series_key IS NOT NULL AND t.series_key = v_event.series_key
             AND t.validity_days IS NOT NULL AND p.status = 'active'
             AND p.expires_at > v_event.start_time AND p.created_at < v_event.end_time);
END $function$;

-- cancel_event: no old registrations to clear before a delete.
CREATE OR REPLACE FUNCTION public.cancel_event(p_event_id uuid, p_source text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_event public.calendar_events;
  v_att record;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Unauthorized'; END IF;
  IF p_source IS NULL OR p_source NOT IN ('google', 'admin', 'tickets') THEN
    RAISE EXCEPTION 'invalid cancel source: %', p_source USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_event FROM calendar_events WHERE id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF v_event.cancelled_at IS NOT NULL THEN RETURN 'already_cancelled'; END IF;

  SELECT * INTO v_att FROM event_attachments(p_event_id);
  IF v_att.guests = 0 AND v_att.role_holders = 0 AND v_att.ticket_rows = 0 THEN
    -- Nobody to tell. Cancelled or denied role requests would block the
    -- delete (RESTRICT / NO ACTION); they belong to nobody still attached.
    DELETE FROM event_role_requests WHERE event_id = p_event_id;
    DELETE FROM calendar_events WHERE id = p_event_id;
    RETURN 'deleted';
  END IF;

  -- A cancel after a restore that followed finalisation is a new cancellation:
  -- the earlier notices told people about a cancellation that was then undone.
  DELETE FROM event_cancel_notices WHERE event_id = p_event_id;
  UPDATE calendar_events SET
    cancelled_at = now(),
    cancelled_source = p_source,
    cancel_finalised_at = NULL,
    -- Google: a grace period in which restoring the event undoes everything.
    -- Admin and tickets: the admin already confirmed in a dialog.
    cancel_finalise_at = now() + CASE p_source WHEN 'google' THEN interval '30 minutes' ELSE interval '0' END
  WHERE id = p_event_id;
  RETURN 'cancelled';
END $function$;

-- ticket_admit: the seat limit is in_person_capacity.
CREATE OR REPLACE FUNCTION public.ticket_admit(p_pass_id uuid, p_event_id uuid, p_attendees jsonb, p_mode text, p_admitted_via text, p_actor uuid, p_at timestamp with time zone)
 RETURNS SETOF ticket_admissions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_event public.calendar_events;
  v_pass public.ticket_passes;
  v_product public.ticket_products;
  v_count integer;
  v_capacity integer;
  v_day_start timestamptz;
  v_closes timestamptz;
  -- 906: a place booked ahead (not at the door, not with a code).
  v_booked boolean := p_admitted_via IN ('registration', 'role');
  -- 906: an online event with no Zoom webinar behind it.
  v_no_zoom boolean;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Unauthorized'; END IF;

  SELECT * INTO v_event FROM calendar_events WHERE id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'event not found' USING ERRCODE = 'TK011'; END IF;
  SELECT * INTO v_pass FROM ticket_passes WHERE id = p_pass_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'pass not found' USING ERRCODE = 'TK011'; END IF;
  SELECT * INTO v_product FROM ticket_products WHERE id = v_pass.product_id;

  IF jsonb_typeof(p_attendees) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'attendees must be an array' USING ERRCODE = 'TK010';
  END IF;
  v_count := jsonb_array_length(p_attendees);
  IF v_count = 0 OR p_at IS NULL OR p_mode IS NULL OR p_mode NOT IN ('online', 'in_person')
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_attendees) a
       WHERE coalesce(btrim(a->>'name'), '') = ''
          OR (p_mode = 'online' AND coalesce(btrim(a->>'email'), '') = '')
     ) THEN
    RAISE EXCEPTION 'invalid attendees or mode' USING ERRCODE = 'TK010';
  END IF;

  IF v_pass.status = 'void' THEN RAISE EXCEPTION 'pass is void' USING ERRCODE = 'TK001'; END IF;
  -- 906: a booked place works on any event; codes, QR and the door stay ticketed-only.
  IF NOT v_booked AND v_event.source::text NOT IN ('zoom', 'portal') THEN
    RAISE EXCEPTION 'not a ticketed event' USING ERRCODE = 'TK002';
  END IF;
  IF v_event.tickets_cancelled_at IS NOT NULL OR v_event.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'session is cancelled' USING ERRCODE = 'TK003';
  END IF;
  IF (v_product.event_id = v_event.id) IS NOT TRUE
     AND (v_product.series_key = v_event.series_key) IS NOT TRUE THEN
    RAISE EXCEPTION 'product does not cover event' USING ERRCODE = 'TK004';
  END IF;
  IF p_at >= v_pass.expires_at OR v_event.start_time >= v_pass.expires_at THEN
    RAISE EXCEPTION 'pass has expired' USING ERRCODE = 'TK005';
  END IF;

  v_day_start := date_trunc('day', v_event.start_time AT TIME ZONE 'Europe/Sofia') AT TIME ZONE 'Europe/Sofia';
  v_closes := v_event.end_time + CASE WHEN p_mode = 'in_person' THEN interval '30 minutes' ELSE interval '0' END;
  IF p_at >= v_closes OR (p_at < v_day_start AND NOT v_booked) THEN
    RAISE EXCEPTION 'outside the redemption window' USING ERRCODE = 'TK006';
  END IF;

  IF v_pass.entries_total - (
       SELECT count(*) FROM ticket_admissions
       WHERE pass_id = v_pass.id AND status IN ('pending_zoom', 'active')
     ) < v_count THEN
    RAISE EXCEPTION 'not enough entries left' USING ERRCODE = 'TK007';
  END IF;

  IF p_mode = 'online' AND (
    (SELECT count(DISTINCT lower(btrim(a->>'email'))) FROM jsonb_array_elements(p_attendees) a) < v_count
    OR EXISTS (
      SELECT 1 FROM ticket_admissions t
      JOIN jsonb_array_elements(p_attendees) a ON lower(t.attendee_email) = lower(btrim(a->>'email'))
      WHERE t.event_id = v_event.id AND t.mode = 'online' AND t.status IN ('pending_zoom', 'active')
    )
  ) THEN
    RAISE EXCEPTION 'online email already admitted' USING ERRCODE = 'TK009';
  END IF;

  -- 906: role holders take no seat. In person, one count across both tables.
  IF p_admitted_via IS DISTINCT FROM 'role' THEN
    IF p_mode = 'online' THEN
      IF v_event.online_capacity IS NOT NULL AND v_count + (
           SELECT count(*) FROM ticket_admissions
           WHERE event_id = v_event.id AND mode = 'online' AND status IN ('pending_zoom', 'active')
             AND admitted_via <> 'role'
         ) > v_event.online_capacity THEN
        RAISE EXCEPTION 'event is full' USING ERRCODE = 'TK008';
      END IF;
    ELSE
      v_capacity := v_event.in_person_capacity;
      IF v_capacity IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('event-capacity:' || v_event.id::text));
        IF v_count + public.in_person_seats_taken(v_event.id, NULL) > v_capacity THEN
          RAISE EXCEPTION 'event is full' USING ERRCODE = 'TK008';
        END IF;
      END IF;
    END IF;
  END IF;

  v_no_zoom := p_mode = 'online' AND v_event.source::text <> 'zoom' AND v_event.zoom_event_ref IS NULL;

  RETURN QUERY
  INSERT INTO ticket_admissions
    (pass_id, event_id, attendee_name, attendee_email, mode, status, admitted_via, zoom_join_link, checked_in_at, checked_in_by)
  SELECT v_pass.id, v_event.id, btrim(a->>'name'), nullif(btrim(a->>'email'), ''), p_mode,
         CASE WHEN p_mode = 'online' AND NOT v_no_zoom THEN 'pending_zoom' ELSE 'active' END,
         p_admitted_via,
         CASE WHEN v_no_zoom THEN nullif(btrim(v_event.meeting_url), '') END,
         -- 906: a booked in-person place is not in the room yet.
         CASE WHEN p_mode = 'in_person' AND NOT v_booked THEN now() END,
         CASE WHEN p_mode = 'in_person' AND NOT v_booked THEN p_actor END
  FROM jsonb_array_elements(p_attendees) a
  RETURNING *;
END $function$;

-- approve_event_role_request: in person when there is a location or a seat limit.
CREATE OR REPLACE FUNCTION public.approve_event_role_request(p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_event_id    uuid;
  v_role_label  text;
  v_profile_id  uuid;
  v_event       public.calendar_events;
  v_profile     public.profiles;
  v_mode        text;
  v_codes       record;
  v_result      jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  SELECT event_id, role_label, profile_id
    INTO v_event_id, v_role_label, v_profile_id
    FROM event_role_requests
   WHERE id = p_request_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Request not found: %', p_request_id;
  END IF;

  IF EXISTS (
    SELECT 1 FROM event_role_requests
     WHERE event_id = v_event_id AND role_label = v_role_label
       AND status = 'approved' AND id <> p_request_id
  ) THEN
    RAISE EXCEPTION 'Slot already filled for role "%" on event %', v_role_label, v_event_id;
  END IF;

  UPDATE event_role_requests
     SET status = 'approved', cancelled_at = NULL, cancelled_by = NULL, updated_at = now()
   WHERE id = p_request_id;

  UPDATE event_role_requests
     SET status = 'denied', updated_at = now()
   WHERE event_id = v_event_id AND role_label = v_role_label
     AND id <> p_request_id AND status = 'pending';

  -- 2612-DEV-926: an approved role holder attends by definition. In person
  -- when the event has a place (a location or a seat limit), else online.
  -- register_free_admission returns the place they already hold, if any.
  SELECT * INTO v_event FROM calendar_events WHERE id = v_event_id;
  SELECT * INTO v_profile FROM profiles WHERE id = v_profile_id;
  v_mode := CASE
    WHEN coalesce(btrim(v_event.location), '') <> '' OR v_event.in_person_capacity IS NOT NULL
      THEN 'in_person'
    WHEN v_event.source::text = 'zoom' OR v_event.zoom_event_ref IS NOT NULL OR coalesce(btrim(v_event.meeting_url), '') <> ''
      THEN CASE WHEN coalesce(btrim(v_profile.contact_email), '') <> '' THEN 'online' ELSE 'in_person' END
    ELSE 'in_person'
  END;
  FOR i IN 1..3 LOOP
    SELECT * INTO v_codes FROM new_pass_codes();
    BEGIN
      PERFORM register_free_admission(
        v_event_id,
        COALESCE(NULLIF(TRIM(COALESCE(v_profile.first_name, '') || ' ' || COALESCE(v_profile.last_name, '')), ''),
                 v_profile.contact_email, 'Member'),
        coalesce(v_profile.contact_email, ''),
        v_profile_id, v_mode, 'role', NULL, v_codes.unlock_code, v_codes.qr_token);
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      IF i = 3 THEN RAISE; END IF;
    END;
  END LOOP;

  SELECT jsonb_build_object(
    'id',          r.id,
    'role_label',  r.role_label,
    'profile_id',  r.profile_id,
    'event_id',    r.event_id,
    'status',      r.status,
    'profile',     jsonb_build_object(
                     'first_name',    p.first_name,
                     'last_name',     p.last_name,
                     'contact_email', p.contact_email
                   ),
    'event',       jsonb_build_object(
                     'title',      e.title,
                     'start_time', e.start_time
                   )
  )
    INTO v_result
    FROM event_role_requests r
    JOIN profiles           p ON p.id = r.profile_id
    JOIN calendar_events    e ON e.id = r.event_id
   WHERE r.id = p_request_id;

  RETURN v_result;
END;
$function$;

-- Nothing reads these any more.
DROP FUNCTION IF EXISTS public.get_event_registrations_for_viewer(uuid, uuid);
DROP FUNCTION IF EXISTS public.increment_share_link_click(uuid);
DROP FUNCTION IF EXISTS public.admin_delete_event_with_registrations(uuid);

ALTER TABLE public.notification_queue DROP CONSTRAINT IF EXISTS notification_queue_registration_id_fkey;
ALTER TABLE public.notification_delivery_log DROP CONSTRAINT IF EXISTS notification_delivery_log_registration_id_fkey;

DROP TABLE public.guest_registrations;
DROP FUNCTION IF EXISTS public.fn_schedule_guest_reminders();
DROP FUNCTION IF EXISTS public.fn_schedule_guest_reminders_record(uuid, timestamptz, text);
DROP FUNCTION IF EXISTS public.enforce_event_guest_capacity();
DROP FUNCTION IF EXISTS public.guest_registrations_frozen();

ALTER TABLE public.calendar_events DROP COLUMN guest_capacity;
ALTER TABLE public.event_share_links DROP COLUMN click_count;

DROP TABLE public.waiting_list;
DROP VIEW public.v_member_history;
