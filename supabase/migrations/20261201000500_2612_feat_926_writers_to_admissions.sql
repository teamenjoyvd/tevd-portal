-- 2612-DEV-926: every registration writes a ticket admission.
--
-- 1. Request a place when full: admission status 'waitlisted'. Seat counts
--    only count 'pending_zoom' and 'active', so a request takes no seat.
--    request_free_place records one; admit_waitlisted lets the person in. Letting
--    in is an admin's decision and may go past capacity (canvas answer 1).
-- 2. Approving a role creates an admission (admitted_via 'role', no seat)
--    instead of a guest_registrations row. The guard now uses IS DISTINCT FROM.
-- 3. journey_rows: exit 'waitlisted'. Same signature as 20261201000400.
--
-- ROLLBACK:
--   re-run approve_event_role_request from 20260816000100 and journey_rows from 20261201000400;
--   DROP FUNCTION IF EXISTS public.admit_waitlisted(uuid, uuid);
--   DROP FUNCTION IF EXISTS public.request_free_place(uuid, text, text, uuid, text, text, text);
--   DROP FUNCTION IF EXISTS public.new_pass_codes();
--   UPDATE public.ticket_admissions SET status = 'revoked' WHERE status = 'waitlisted';
--   ALTER TABLE public.ticket_admissions DROP CONSTRAINT ticket_admissions_status_check,
--     ADD CONSTRAINT ticket_admissions_status_check CHECK (status IN ('pending_zoom', 'active', 'revoked'));

ALTER TABLE public.ticket_admissions
  DROP CONSTRAINT ticket_admissions_status_check,
  ADD CONSTRAINT ticket_admissions_status_check CHECK (status IN ('pending_zoom', 'active', 'revoked', 'waitlisted'));

-- Codes made in SQL, in the format of lib/server/tickets/codes.ts: 8 characters
-- from the 32-letter alphabet (one random byte mod 32, so no bias), and 32
-- random bytes as base64url.
CREATE OR REPLACE FUNCTION public.new_pass_codes(OUT unlock_code text, OUT qr_token text)
LANGUAGE sql VOLATILE SET search_path = public, pg_temp AS $$
  SELECT
    (SELECT string_agg(substr('23456789ABCDEFGHJKLMNPQRSTUVWXYZ', get_byte(b, i) % 32 + 1, 1), '' ORDER BY i)
       FROM (SELECT extensions.gen_random_bytes(8) AS b) r, generate_series(0, 7) i),
    rtrim(translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/', '-_'), '=')
$$;
REVOKE EXECUTE ON FUNCTION public.new_pass_codes() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.new_pass_codes() TO service_role;

-- A request for a place on a full event. Returns the place already held or
-- requested, if any: {created, admission}.
CREATE OR REPLACE FUNCTION public.request_free_place(
  p_event_id uuid, p_name text, p_email text, p_profile_id uuid, p_mode text,
  p_unlock_code text, p_qr_token text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_event public.calendar_events;
  v_product public.ticket_products;
  v_admission public.ticket_admissions;
  v_pass_id uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Unauthorized'; END IF;
  IF p_mode IS NULL OR p_mode NOT IN ('online', 'in_person') OR coalesce(btrim(p_name), '') = ''
     OR (p_mode = 'online' AND coalesce(btrim(p_email), '') = '') THEN
    RAISE EXCEPTION 'invalid registration' USING ERRCODE = 'TK010';
  END IF;

  SELECT * INTO v_event FROM calendar_events WHERE id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'event not found' USING ERRCODE = 'TK011'; END IF;
  IF v_event.cancelled_at IS NOT NULL OR v_event.tickets_cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'session is cancelled' USING ERRCODE = 'TK003';
  END IF;
  IF now() >= v_event.end_time THEN
    RAISE EXCEPTION 'outside the redemption window' USING ERRCODE = 'TK006';
  END IF;

  SELECT a.* INTO v_admission FROM ticket_admissions a
  JOIN ticket_passes tp ON tp.id = a.pass_id
  WHERE a.event_id = p_event_id AND a.status IN ('pending_zoom', 'active', 'waitlisted')
    AND (
      (coalesce(btrim(p_email), '') <> '' AND lower(coalesce(a.attendee_email, tp.holder_email)) = lower(btrim(p_email)))
      OR (p_profile_id IS NOT NULL AND tp.holder_profile_id = p_profile_id)
    )
  ORDER BY a.created_at LIMIT 1;
  IF FOUND THEN RETURN jsonb_build_object('created', false, 'admission', to_jsonb(v_admission)); END IF;

  SELECT * INTO v_product FROM ticket_products
  WHERE kind = 'free_registration' AND active
    AND (event_id = v_event.id OR series_key = v_event.series_key)
  ORDER BY event_id NULLS LAST LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'no free registration for event' USING ERRCODE = 'TK004'; END IF;

  INSERT INTO ticket_passes
    (product_id, holder_name, holder_email, holder_profile_id, entries_total, expires_at, unlock_code, qr_token)
  VALUES (v_product.id, btrim(p_name), coalesce(btrim(p_email), ''), p_profile_id, 1,
          v_event.end_time + interval '30 minutes', p_unlock_code, p_qr_token)
  RETURNING id INTO v_pass_id;

  INSERT INTO ticket_admissions (pass_id, event_id, attendee_name, attendee_email, mode, status, admitted_via)
  VALUES (v_pass_id, p_event_id, btrim(p_name), nullif(btrim(p_email), ''), p_mode, 'waitlisted', 'registration')
  RETURNING * INTO v_admission;
  RETURN jsonb_build_object('created', true, 'admission', to_jsonb(v_admission));
END $$;
REVOKE EXECUTE ON FUNCTION public.request_free_place(uuid, text, text, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_free_place(uuid, text, text, uuid, text, text, text) TO service_role;

-- An admin lets a waiting person in, past capacity if need be. Returns the
-- admission, now 'pending_zoom' (a Zoom event: the app registers it) or
-- 'active'; NULL when it was not waiting (already let in, or withdrawn).
CREATE OR REPLACE FUNCTION public.admit_waitlisted(p_admission_id uuid, p_actor uuid)
RETURNS public.ticket_admissions
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_row public.ticket_admissions;
  v_event public.calendar_events;
  v_no_zoom boolean;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Unauthorized'; END IF;
  SELECT * INTO v_row FROM ticket_admissions WHERE id = p_admission_id FOR UPDATE;
  IF NOT FOUND OR v_row.status IS DISTINCT FROM 'waitlisted' THEN RETURN NULL; END IF;
  SELECT * INTO v_event FROM calendar_events WHERE id = v_row.event_id;
  IF v_event.cancelled_at IS NOT NULL OR v_event.tickets_cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'session is cancelled' USING ERRCODE = 'TK003';
  END IF;
  v_no_zoom := v_row.mode = 'online' AND v_event.source::text <> 'zoom' AND v_event.zoom_event_ref IS NULL;
  UPDATE ticket_admissions SET
    status = CASE WHEN v_row.mode = 'online' AND NOT v_no_zoom THEN 'pending_zoom' ELSE 'active' END,
    zoom_join_link = CASE WHEN v_no_zoom THEN nullif(btrim(v_event.meeting_url), '') ELSE zoom_join_link END,
    admitted_via = 'admin'
  WHERE id = p_admission_id
  RETURNING * INTO v_row;
  RETURN v_row;
END $$;
REVOKE EXECUTE ON FUNCTION public.admit_waitlisted(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admit_waitlisted(uuid, uuid) TO service_role;

-- As 20260816000100 except the guard (IS DISTINCT FROM) and the attendance
-- block: the holder gets a ticket admission, not a guest row.
CREATE OR REPLACE FUNCTION public.approve_event_role_request(p_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
    WHEN coalesce(btrim(v_event.location), '') <> '' OR v_event.in_person_capacity IS NOT NULL OR v_event.guest_capacity IS NOT NULL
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
$$;

-- 926: as 20261201000400, plus the 'waitlisted' exit.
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
  exit                 text,
  participation_source text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_threshold integer := 15;
  v_minutes   numeric;
  v_email_ok  boolean := public.email_tracking_ok();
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
      a.participation_source                          AS r_minutes_source,
      a.checked_in_at IS NOT NULL                     AS r_checked_in,
      a.cancelled_at                                  AS r_cancelled_at,
      (a.status = 'revoked' OR tp.status = 'void')    AS r_cancelled,
      false                                           AS r_link_revoked_unconfirmed,
      CASE WHEN a.status = 'pending_zoom'
           THEN CASE WHEN a.zoom_attempts >= 2 THEN 'zoom_failed' ELSE 'zoom_pending' END
      END                                             AS r_zoom_exit,
      a.status = 'waitlisted'                         AS r_waitlisted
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
      NULL::text,
      false,
      gr.cancelled_at,
      gr.cancelled_at IS NOT NULL,
      (gr.status = 'pending' AND gr.attended_at IS NULL AND gr.join_clicked_at IS NULL
       AND sl0.revoked_at IS NOT NULL),
      NULL::text,
      false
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
      WHEN s.r_waitlisted THEN 'waitlisted'
      WHEN s.r_link_revoked_unconfirmed THEN 'revoked'
      WHEN s.r_zoom_exit IS NOT NULL AND s.r_stage IN ('registered', 'email_received') THEN s.r_zoom_exit
      WHEN s.r_stage = 'registered' AND s.r_bounced_at IS NOT NULL THEN 'no_email'
      WHEN s.r_stage = 'registered' AND s.r_sent_at < now() - interval '10 minutes'
        THEN CASE WHEN v_email_ok THEN 'no_email' ELSE 'email_unknown' END
    END,
    s.r_minutes_source
  FROM staged s
  LEFT JOIN public.event_share_links sl ON sl.id = s.r_share_link_id
  LEFT JOIN public.profiles          sp ON sp.id = sl.profile_id
  ORDER BY s.r_registered_at DESC;
END;
$$;


