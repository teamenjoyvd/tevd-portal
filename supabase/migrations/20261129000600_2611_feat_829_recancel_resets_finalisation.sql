-- 2611-DEV-829: cancelling an event that was restored after finalisation is a
-- new cancellation. cancel_event now clears cancel_finalised_at and the
-- event's event_cancel_notices, so the finalisation job runs again and tells
-- everyone attached now. Before, the job never picked such an event up
-- (it waits for cancel_finalised_at IS NULL). Same signature and return values.

CREATE OR REPLACE FUNCTION public.cancel_event(p_event_id uuid, p_source text)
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
END $$;

REVOKE EXECUTE ON FUNCTION public.cancel_event(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_event(uuid, text) TO service_role;

-- ROLLBACK:
-- CREATE OR REPLACE FUNCTION public.cancel_event(p_event_id uuid, p_source text)
-- RETURNS text
-- LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
-- DECLARE
--   v_event public.calendar_events;
--   v_att record;
-- BEGIN
--   IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Unauthorized'; END IF;
--   IF p_source IS NULL OR p_source NOT IN ('google', 'admin', 'tickets') THEN
--     RAISE EXCEPTION 'invalid cancel source: %', p_source USING ERRCODE = '22023';
--   END IF;
--
--   SELECT * INTO v_event FROM calendar_events WHERE id = p_event_id FOR UPDATE;
--   IF NOT FOUND THEN RETURN 'not_found'; END IF;
--   IF v_event.cancelled_at IS NOT NULL THEN RETURN 'already_cancelled'; END IF;
--
--   SELECT * INTO v_att FROM event_attachments(p_event_id);
--   IF v_att.guests = 0 AND v_att.role_holders = 0 AND v_att.ticket_rows = 0 THEN
--     -- Nobody to tell. Cancelled registrations and cancelled or denied role
--     -- requests would block the delete (RESTRICT / NO ACTION); they belong to
--     -- nobody still attached.
--     DELETE FROM guest_registrations WHERE event_id = p_event_id;
--     DELETE FROM event_role_requests WHERE event_id = p_event_id;
--     DELETE FROM calendar_events WHERE id = p_event_id;
--     RETURN 'deleted';
--   END IF;
--
--   UPDATE calendar_events SET
--     cancelled_at = now(),
--     cancelled_source = p_source,
--     -- Google: a grace period in which restoring the event undoes everything.
--     -- Admin and tickets: the admin already confirmed in a dialog.
--     cancel_finalise_at = now() + CASE p_source WHEN 'google' THEN interval '30 minutes' ELSE interval '0' END
--   WHERE id = p_event_id;
--   RETURN 'cancelled';
-- END $$;
