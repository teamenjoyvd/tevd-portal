-- 2611-DEV-823 (#821): cancelling an event becomes a state when someone is
-- attached to it, and a delete when nobody is.
--
-- Attached (the epic's definition):
--   guest_registrations with cancelled_at IS NULL;
--   event_role_requests with cancelled_at IS NULL and status pending/approved;
--   any ticket_products.event_id, ticket_orders.door_event_id or
--   ticket_admissions.event_id row.
-- Empty role slots, share links, reminders and queue rows do not count: they
-- cascade with the delete.
--
-- Nothing calls these yet. Callers arrive in #827 (admin, tickets) and #828
-- (Google sync); notices and ticket consequences in #826 (finalisation job),
-- which also clears the event's pending reminder queue rows. Expand-only.
--
-- ROLLBACK:
--   DROP FUNCTION public.restore_event(uuid);
--   DROP FUNCTION public.cancel_event(uuid, text);
--   DROP FUNCTION public.event_attachments(uuid);
--   Re-run the CREATE FUNCTION public.ticket_admit block from
--     20261124000000_2611_feat_775_ticketing.sql as CREATE OR REPLACE.
--   DROP INDEX public.calendar_events_cancel_due_idx;
--   ALTER TABLE public.calendar_events DROP COLUMN cancelled_at, DROP COLUMN cancelled_source,
--     DROP COLUMN cancel_finalise_at, DROP COLUMN cancel_finalised_at;

ALTER TABLE public.calendar_events
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN cancelled_source text CHECK (cancelled_source IN ('google', 'admin', 'tickets')),
  -- When the finalisation job (#826) may notify and apply ticket consequences.
  ADD COLUMN cancel_finalise_at timestamptz,
  ADD COLUMN cancel_finalised_at timestamptz,
  ADD CONSTRAINT calendar_events_cancel_consistent CHECK (
    (cancelled_at IS NULL) = (cancelled_source IS NULL)
    AND (cancelled_at IS NULL) = (cancel_finalise_at IS NULL)
  );

CREATE INDEX calendar_events_cancel_due_idx ON public.calendar_events (cancel_finalise_at)
  WHERE cancelled_at IS NOT NULL AND cancel_finalised_at IS NULL;

-- Who is attached to an event. Also what the admin confirm dialog shows (#827).
CREATE FUNCTION public.event_attachments(p_event_id uuid)
RETURNS TABLE (guests integer, role_holders integer, ticket_rows integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Unauthorized'; END IF;
  RETURN QUERY SELECT
    (SELECT count(*)::integer FROM guest_registrations
       WHERE event_id = p_event_id AND cancelled_at IS NULL),
    (SELECT count(*)::integer FROM event_role_requests
       WHERE event_id = p_event_id AND cancelled_at IS NULL AND status IN ('pending', 'approved')),
    (SELECT count(*)::integer FROM ticket_products WHERE event_id = p_event_id)
      + (SELECT count(*)::integer FROM ticket_orders WHERE door_event_id = p_event_id)
      + (SELECT count(*)::integer FROM ticket_admissions WHERE event_id = p_event_id);
END $$;

-- The one cancel action (#821). Returns 'deleted' | 'cancelled' |
-- 'already_cancelled' | 'not_found'. Idempotent.
CREATE FUNCTION public.cancel_event(p_event_id uuid, p_source text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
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
    -- Nobody to tell. Cancelled registrations and cancelled or denied role
    -- requests would block the delete (RESTRICT / NO ACTION); they belong to
    -- nobody still attached.
    DELETE FROM guest_registrations WHERE event_id = p_event_id;
    DELETE FROM event_role_requests WHERE event_id = p_event_id;
    DELETE FROM calendar_events WHERE id = p_event_id;
    RETURN 'deleted';
  END IF;

  UPDATE calendar_events SET
    cancelled_at = now(),
    cancelled_source = p_source,
    -- Google: a grace period in which restoring the event undoes everything.
    -- Admin and tickets: the admin already confirmed in a dialog.
    cancel_finalise_at = now() + CASE p_source WHEN 'google' THEN interval '30 minutes' ELSE interval '0' END
  WHERE id = p_event_id;
  RETURN 'cancelled';
END $$;

-- Returns 'restored' | 'not_cancelled' | 'not_found'. After finalisation the
-- event is live again but cancel_finalised_at stays, so the admin to-do list
-- (#829) can show that notices went out and ticket consequences stand.
CREATE FUNCTION public.restore_event(p_event_id uuid)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_event public.calendar_events;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Unauthorized'; END IF;
  SELECT * INTO v_event FROM calendar_events WHERE id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF v_event.cancelled_at IS NULL THEN RETURN 'not_cancelled'; END IF;
  UPDATE calendar_events SET cancelled_at = NULL, cancelled_source = NULL, cancel_finalise_at = NULL
  WHERE id = p_event_id;
  RETURN 'restored';
END $$;

-- 2611-DEV-823: same body as 20261124000000, plus the cancelled_at check.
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
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Unauthorized'; END IF;

  SELECT * INTO v_event FROM calendar_events WHERE id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'event not found' USING ERRCODE = 'TK011'; END IF;
  SELECT * INTO v_pass FROM ticket_passes WHERE id = p_pass_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'pass not found' USING ERRCODE = 'TK011'; END IF;
  SELECT * INTO v_product FROM ticket_products WHERE id = v_pass.product_id;

  -- Separate statement: jsonb_array_length errors on a non-array, and AND/OR
  -- does not promise evaluation order.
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
  IF v_event.source::text NOT IN ('zoom', 'portal') THEN
    RAISE EXCEPTION 'not a ticketed event' USING ERRCODE = 'TK002';
  END IF;
  -- 2611-DEV-823: an event cancelled through cancel_event refuses admissions
  -- exactly like a cancelled ticket session (same TK003, same message mapping).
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
  -- Free registration opens as soon as the product is active, not on the day.
  IF p_at >= v_closes OR (p_at < v_day_start AND p_admitted_via <> 'registration') THEN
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

  v_capacity := CASE p_mode WHEN 'online' THEN v_event.online_capacity ELSE v_event.in_person_capacity END;
  IF v_capacity IS NOT NULL AND v_count + (
       SELECT count(*) FROM ticket_admissions
       WHERE event_id = v_event.id AND mode = p_mode AND status IN ('pending_zoom', 'active')
     ) > v_capacity THEN
    RAISE EXCEPTION 'event is full' USING ERRCODE = 'TK008';
  END IF;

  RETURN QUERY
  INSERT INTO ticket_admissions
    (pass_id, event_id, attendee_name, attendee_email, mode, status, admitted_via, checked_in_at, checked_in_by)
  SELECT v_pass.id, v_event.id, btrim(a->>'name'), nullif(btrim(a->>'email'), ''), p_mode,
         CASE p_mode WHEN 'online' THEN 'pending_zoom' ELSE 'active' END, p_admitted_via,
         CASE p_mode WHEN 'in_person' THEN now() END,
         CASE p_mode WHEN 'in_person' THEN p_actor END
  FROM jsonb_array_elements(p_attendees) a
  RETURNING *;
END $$;

REVOKE EXECUTE ON FUNCTION public.event_attachments(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cancel_event(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.restore_event(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.event_attachments(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_event(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.restore_event(uuid) TO service_role;
