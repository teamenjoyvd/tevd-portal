-- ROLLBACK: CREATE OR REPLACE FUNCTION public.cancel_ticketed_session with the
--           source check restored after the 'event not found' line:
--             IF v_event.source::text NOT IN ('zoom', 'portal') THEN
--               RAISE EXCEPTION 'not a ticketed event' USING ERRCODE = 'TK002';
--             END IF;
--           (body otherwise as in 20261124000000_2611_feat_775_ticketing.sql)
-- ============================================================
-- [2612-DEV-970] Cancelling a Google event that took registrations never finishes
--
-- Since 2612-DEV-906 every registration is an admission, on any event, so a
-- Google Calendar event with registration open counts as ticketed and its
-- cancellation runs cancelSession -> cancel_ticketed_session. That function
-- still refused every source but zoom and portal (TK002), so the
-- event-cancellations job threw on every run: no notices, no finalisation.
-- Revoking places and extending series passes is right for any event; codes,
-- QR and walk-ins stay ticketed-only in ticket_admit and register_free_admission.
-- ============================================================

CREATE OR REPLACE FUNCTION public.cancel_ticketed_session(p_event_id uuid, p_actor uuid)
 RETURNS SETOF ticket_admissions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE
  v_event public.calendar_events;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Unauthorized'; END IF;

  SELECT * INTO v_event FROM calendar_events WHERE id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'event not found' USING ERRCODE = 'TK011'; END IF;
  IF v_event.tickets_cancelled_at IS NOT NULL THEN RETURN; END IF;

  UPDATE calendar_events SET tickets_cancelled_at = now() WHERE id = p_event_id;

  WITH extended AS (
    UPDATE ticket_passes p SET expires_at = p.expires_at + interval '7 days'
    FROM ticket_products t
    WHERE t.id = p.product_id AND t.series_key = v_event.series_key AND t.validity_days IS NOT NULL
      AND p.status = 'active' AND p.expires_at > v_event.start_time AND p.created_at < v_event.end_time
    RETURNING p.id, p.expires_at
  )
  INSERT INTO ticket_audit (actor_profile_id, action, pass_id, before, after)
  SELECT p_actor, 'session_cancelled_extend', id,
         jsonb_build_object('expires_at', expires_at - interval '7 days'),
         jsonb_build_object('expires_at', expires_at, 'event_id', p_event_id)
  FROM extended;

  RETURN QUERY
  UPDATE ticket_admissions SET status = 'revoked'
  WHERE event_id = p_event_id AND status IN ('pending_zoom', 'active')
  RETURNING *;
END $$;
