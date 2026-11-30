-- ROLLBACK: re-run 20261129000100 (ticket_admit), 20261124000000 (register_free_admission),
--           20260811000100 (enforce_event_guest_capacity) and 20261130000600 (journey_rows);
--           ALTER TABLE public.ticket_admissions DROP CONSTRAINT ticket_admissions_admitted_via_check,
--             ADD CONSTRAINT ticket_admissions_admitted_via_check CHECK (admitted_via IN
--             ('registration','code','qr','search','walk_in','admin','door_purchase')),
--             DROP COLUMN cancelled_at, DROP COLUMN cancelled_by;
--           (delete any admitted_via = 'role' rows first)
-- ============================================================
-- [2611-DEV-906] Admissions can hold every registration (ADR-022 step 4a)
--
-- Schema only: no writer moves here. After this, register_free_admission can
-- take every kind of free place that guest_registrations takes today:
--
--  * in person, not only online. A registration is not a door check-in, so
--    checked_in_at stays empty until the door scans it;
--  * a role holder (admitted_via 'role'), exempt from capacity like today;
--  * on any event source, not only zoom/portal: registration and role places
--    skip the "ticketed event" check, which still guards codes, QR and the door;
--  * an online event with no Zoom webinar: the admission is active at once and
--    its link is the event's meeting URL (it may be empty: the page says not ready);
--  * an event with no ticket product at all: a free one is created inside the
--    locked transaction. A paid product, or a deactivated free one, is left
--    as it is (paid stays paid; deactivated means registration is closed).
--
-- One in-person seat count while both tables are written: the cap is
-- in_person_capacity, else guest_capacity; the count is active non-role
-- guest_registrations plus active non-role in-person admissions; both writers
-- take the same advisory lock ('event-capacity:' || event id). The trigger on
-- guest_registrations keeps its SQLSTATE P0718; ticket_admit keeps TK008.
--
-- ticket_admissions.cancelled_at / cancelled_by record who ended a place and
-- when (the attendee themself: cancelled_by NULL). journey_rows reads it.
-- ============================================================

ALTER TABLE public.ticket_admissions
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN cancelled_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  DROP CONSTRAINT ticket_admissions_admitted_via_check,
  ADD CONSTRAINT ticket_admissions_admitted_via_check
    CHECK (admitted_via IN ('registration', 'code', 'qr', 'search', 'walk_in', 'admin', 'door_purchase', 'role'));

-- Seats taken in person on an event, across both tables. Role holders are staff.
-- The caller holds the advisory lock. p_exclude_registration: a guest row's own
-- pre-image when it moves (see 20260811000100).
CREATE OR REPLACE FUNCTION public.in_person_seats_taken(p_event_id uuid, p_exclude_registration uuid)
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT (
    SELECT count(*) FROM guest_registrations gr
    WHERE gr.event_id = p_event_id AND gr.cancelled_at IS NULL
      AND gr.id IS DISTINCT FROM p_exclude_registration
      AND NOT EXISTS (
        SELECT 1 FROM event_role_requests err
        WHERE err.event_id = gr.event_id AND err.profile_id = gr.profile_id AND err.status = 'approved')
  )::integer + (
    SELECT count(*) FROM ticket_admissions a
    WHERE a.event_id = p_event_id AND a.mode = 'in_person'
      AND a.status IN ('pending_zoom', 'active') AND a.admitted_via <> 'role'
  )::integer
$$;
REVOKE EXECUTE ON FUNCTION public.in_person_seats_taken(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.in_person_seats_taken(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.enforce_event_guest_capacity()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_capacity integer;
BEGIN
  -- Unchanged from 20260811000100 except the cap and the count, which now
  -- include in-person admissions (2611-DEV-906). Reasons for each exit: there.
  IF NEW.cancelled_at IS NOT NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE'
     AND OLD.cancelled_at IS NULL
     AND OLD.event_id = NEW.event_id
     AND OLD.profile_id IS NOT DISTINCT FROM NEW.profile_id THEN
    RETURN NEW;
  END IF;

  SELECT coalesce(in_person_capacity, guest_capacity) INTO v_capacity
    FROM public.calendar_events WHERE id = NEW.event_id;
  IF v_capacity IS NULL THEN RETURN NEW; END IF;

  IF NEW.profile_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.event_role_requests err
     WHERE err.event_id = NEW.event_id AND err.profile_id = NEW.profile_id AND err.status = 'approved'
  ) THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('event-capacity:' || NEW.event_id::text));
  IF public.in_person_seats_taken(NEW.event_id, NEW.id) >= v_capacity THEN
    RAISE EXCEPTION 'Event % has reached its guest capacity (%)', NEW.event_id, v_capacity
      USING ERRCODE = 'P0718';
  END IF;
  RETURN NEW;
END;
$$;

-- Same body as 20261129000100 except where marked 906.
CREATE OR REPLACE FUNCTION public.ticket_admit(
  p_pass_id uuid, p_event_id uuid, p_attendees jsonb, p_mode text,
  p_admitted_via text, p_actor uuid, p_at timestamptz
) RETURNS SETOF public.ticket_admissions
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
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
      v_capacity := coalesce(v_event.in_person_capacity, v_event.guest_capacity);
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
END $$;

-- Same contract as 20261124000000; 906 widens what it accepts.
CREATE OR REPLACE FUNCTION public.register_free_admission(
  p_event_id uuid, p_name text, p_email text, p_profile_id uuid, p_mode text,
  p_admitted_via text, p_actor uuid, p_unlock_code text, p_qr_token text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_event public.calendar_events;
  v_product public.ticket_products;
  v_admission public.ticket_admissions;
  v_pass_id uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Unauthorized'; END IF;
  -- registration and role: either mode. walk_in: the door, in person only.
  IF p_admitted_via IS NULL OR p_admitted_via NOT IN ('registration', 'walk_in', 'role')
     OR p_mode IS NULL OR p_mode NOT IN ('online', 'in_person')
     OR (p_admitted_via = 'walk_in' AND p_mode <> 'in_person')
     OR coalesce(btrim(p_name), '') = '' THEN
    RAISE EXCEPTION 'invalid registration' USING ERRCODE = 'TK010';
  END IF;

  SELECT * INTO v_event FROM calendar_events WHERE id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'event not found' USING ERRCODE = 'TK011'; END IF;
  IF p_admitted_via = 'walk_in' AND v_event.source::text NOT IN ('zoom', 'portal') THEN
    RAISE EXCEPTION 'not a ticketed event' USING ERRCODE = 'TK002';
  END IF;

  -- Registering twice returns the place already held: online by address, any
  -- booked place by the profile behind it.
  IF p_admitted_via <> 'walk_in' THEN
    SELECT a.* INTO v_admission FROM ticket_admissions a
    JOIN ticket_passes tp ON tp.id = a.pass_id
    WHERE a.event_id = p_event_id AND a.mode = p_mode AND a.status IN ('pending_zoom', 'active')
      AND (
        (p_mode = 'online' AND lower(a.attendee_email) = lower(btrim(p_email)))
        OR (p_profile_id IS NOT NULL AND tp.holder_profile_id = p_profile_id)
      )
    ORDER BY a.created_at LIMIT 1;
    IF FOUND THEN RETURN jsonb_build_object('created', false, 'admission', to_jsonb(v_admission)); END IF;
  END IF;

  SELECT * INTO v_product FROM ticket_products
  WHERE kind = 'free_registration' AND active
    AND (event_id = v_event.id OR series_key = v_event.series_key)
  ORDER BY event_id NULLS LAST LIMIT 1;
  IF NOT FOUND THEN
    -- 906: an event with no ticket product of any kind gets a free one. Any
    -- product means someone set this event up: a paid one stays paid, and a
    -- deactivated free one means registration is closed.
    IF p_admitted_via = 'walk_in' OR EXISTS (
      SELECT 1 FROM ticket_products
      WHERE event_id = v_event.id OR (series_key IS NOT NULL AND series_key = v_event.series_key)
    ) THEN
      RAISE EXCEPTION 'no free registration for event' USING ERRCODE = 'TK004';
    END IF;
    INSERT INTO ticket_products (kind, price_cents, entries, event_id, active)
    VALUES ('free_registration', 0, 1, v_event.id, true)
    RETURNING * INTO v_product;
  END IF;

  INSERT INTO ticket_passes
    (product_id, holder_name, holder_email, holder_profile_id, entries_total, expires_at, unlock_code, qr_token)
  VALUES (v_product.id, btrim(p_name), coalesce(btrim(p_email), ''), p_profile_id, 1,
          v_event.end_time + interval '30 minutes', p_unlock_code, p_qr_token)
  RETURNING id INTO v_pass_id;

  SELECT * INTO v_admission FROM ticket_admit(
    v_pass_id, p_event_id, jsonb_build_array(jsonb_build_object('name', p_name, 'email', p_email)),
    p_mode, p_admitted_via, p_actor, now());
  RETURN jsonb_build_object('created', true, 'admission', to_jsonb(v_admission));
END $$;

-- 906: journey_rows reads admissions.cancelled_at. Otherwise as 20261130000600.
CREATE OR REPLACE FUNCTION public.journey_rows(p_event_id uuid)
RETURNS TABLE(
  source               text,
  id                   uuid,
  pass_id              uuid,
  name                 text,
  email                text,
  profile_id           uuid,
  is_member            boolean,
  mode                 text,
  admitted_via         text,
  share_link_id        uuid,
  sharer_profile_id    uuid,
  sharer_name          text,
  registered_at        timestamptz,
  email_sent_at        timestamptz,
  email_delivered_at   timestamptz,
  email_bounced_at     timestamptz,
  join_clicked_at      timestamptz,
  in_meeting_at        timestamptz,
  left_at              timestamptz,
  participated_minutes integer,
  cancelled_at         timestamptz,
  stage                text,
  exit                 text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_threshold integer := 15;
  v_minutes   numeric;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'journey_rows is service_role only';
  END IF;

  SELECT EXTRACT(EPOCH FROM (ce.end_time - ce.start_time)) / 60 INTO v_minutes
  FROM public.calendar_events ce WHERE ce.id = p_event_id;
  IF v_minutes IS NOT NULL AND v_minutes > 0 AND v_minutes < 30 THEN
    v_threshold := CEIL(v_minutes / 2);
  END IF;

  RETURN QUERY
  WITH raw AS (
    SELECT
      'admission'::text                               AS r_source,
      a.id                                            AS r_id,
      a.pass_id                                       AS r_pass_id,
      a.attendee_name                                 AS r_name,
      COALESCE(a.attendee_email, tp.holder_email)     AS r_email,
      tp.holder_profile_id                            AS r_profile_id,
      a.mode                                          AS r_mode,
      a.admitted_via                                  AS r_admitted_via,
      -- The paid path credits the order, not the admission (1e).
      COALESCE(a.share_link_id, o.share_link_id)      AS r_share_link_id,
      a.created_at                                    AS r_registered_at,
      COALESCE(m.created_at, tp.email_sent_at)        AS r_sent_at,
      m.delivered_at                                  AS r_delivered_at,
      m.bounced_at                                    AS r_bounced_at,
      a.join_clicked_at                               AS r_clicked_at,
      COALESCE(a.attended_online_at, a.checked_in_at) AS r_in_meeting_at,
      a.zoom_left_at                                  AS r_left_at,
      a.participated_minutes                          AS r_minutes,
      a.checked_in_at IS NOT NULL                     AS r_checked_in,
      a.cancelled_at                                  AS r_cancelled_at,
      (a.status = 'revoked' OR tp.status = 'void')    AS r_cancelled,
      false                                           AS r_link_revoked_unconfirmed,
      CASE WHEN a.status = 'pending_zoom'
           THEN CASE WHEN a.zoom_attempts >= 2 THEN 'zoom_failed' ELSE 'zoom_pending' END
      END                                             AS r_zoom_exit
    FROM public.ticket_admissions a
    JOIN public.ticket_passes tp ON tp.id = a.pass_id
    LEFT JOIN public.ticket_orders o ON o.id = tp.order_id
    LEFT JOIN LATERAL (
      SELECT l.created_at, l.delivered_at, l.bounced_at
      FROM public.notification_delivery_log l
      WHERE l.admission_id = a.id
      ORDER BY l.created_at DESC
      LIMIT 1
    ) m ON true
    WHERE a.event_id = p_event_id

    UNION ALL

    SELECT
      'registration'::text,
      gr.id,
      NULL::uuid,
      gr.name,
      gr.email,
      gr.profile_id,
      NULL::text,
      CASE WHEN gr.profile_id IS NULL THEN 'share' ELSE 'member' END,
      gr.share_link_id,
      gr.created_at,
      m.created_at,
      m.delivered_at,
      m.bounced_at,
      COALESCE(gr.join_clicked_at, gr.attended_at),
      NULL::timestamptz,
      NULL::timestamptz,
      NULL::integer,
      false,
      gr.cancelled_at,
      gr.cancelled_at IS NOT NULL,
      (gr.status = 'pending' AND gr.attended_at IS NULL AND gr.join_clicked_at IS NULL
       AND sl0.revoked_at IS NOT NULL),
      NULL::text
    FROM public.guest_registrations gr
    LEFT JOIN public.event_share_links sl0 ON sl0.id = gr.share_link_id
    LEFT JOIN LATERAL (
      SELECT l.created_at, l.delivered_at, l.bounced_at
      FROM public.notification_delivery_log l
      WHERE l.registration_id = gr.id
      ORDER BY l.created_at DESC
      LIMIT 1
    ) m ON true
    WHERE gr.event_id = p_event_id
  ),
  staged AS (
    SELECT r.*,
      CASE
        WHEN r.r_checked_in OR r.r_minutes >= v_threshold THEN 'participated'
        WHEN r.r_in_meeting_at IS NOT NULL THEN 'in_meeting'
        WHEN r.r_clicked_at    IS NOT NULL THEN 'clicked'
        WHEN r.r_delivered_at  IS NOT NULL THEN 'email_received'
        ELSE 'registered'
      END AS r_stage
    FROM raw r
  )
  SELECT
    s.r_source,
    s.r_id,
    s.r_pass_id,
    s.r_name,
    s.r_email,
    s.r_profile_id,
    s.r_profile_id IS NOT NULL,
    s.r_mode,
    s.r_admitted_via,
    s.r_share_link_id,
    sl.profile_id,
    NULLIF(TRIM(COALESCE(sp.first_name, '') || ' ' || COALESCE(sp.last_name, '')), ''),
    s.r_registered_at,
    s.r_sent_at,
    s.r_delivered_at,
    s.r_bounced_at,
    s.r_clicked_at,
    s.r_in_meeting_at,
    s.r_left_at,
    s.r_minutes,
    s.r_cancelled_at,
    s.r_stage,
    CASE
      WHEN s.r_cancelled THEN 'cancelled'
      WHEN s.r_link_revoked_unconfirmed THEN 'revoked'
      WHEN s.r_zoom_exit IS NOT NULL AND s.r_stage IN ('registered', 'email_received') THEN s.r_zoom_exit
      WHEN s.r_stage = 'registered'
       AND (s.r_bounced_at IS NOT NULL OR s.r_sent_at < now() - interval '10 minutes') THEN 'no_email'
    END
  FROM staged s
  LEFT JOIN public.event_share_links sl ON sl.id = s.r_share_link_id
  LEFT JOIN public.profiles          sp ON sp.id = sl.profile_id
  ORDER BY s.r_registered_at DESC;
END;
$$;

COMMENT ON FUNCTION public.journey_rows(uuid) IS
  'ADR-022: every person on an event with each signal, stage and exit, unfiltered and unmasked. Service role only. Viewers read event_journey, which applies tiering and masking on top; the attendee join page reads one row by id.';

REVOKE EXECUTE ON FUNCTION public.journey_rows(uuid) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.journey_rows(uuid) TO service_role;
