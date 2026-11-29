-- 2611-DEV-827: a series session is attached while an active series pass
-- covers it, even before anyone has an admission. Without this, cancelling a
-- Zoom series session nobody had booked yet would delete it, and its pass
-- holders would get neither the 7-day extension nor a notice. "Covers" is the
-- rule cancel_ticketed_session extends by: same series_key, a validity-days
-- product, an active pass bought before the session ended and valid past its
-- start.

CREATE OR REPLACE FUNCTION public.event_attachments(p_event_id uuid)
RETURNS TABLE (guests integer, role_holders integer, ticket_rows integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_event public.calendar_events;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Unauthorized'; END IF;
  SELECT * INTO v_event FROM calendar_events WHERE id = p_event_id;
  RETURN QUERY SELECT
    (SELECT count(*)::integer FROM guest_registrations
       WHERE event_id = p_event_id AND cancelled_at IS NULL),
    (SELECT count(*)::integer FROM event_role_requests
       WHERE event_id = p_event_id AND cancelled_at IS NULL AND status IN ('pending', 'approved')),
    (SELECT count(*)::integer FROM ticket_products WHERE event_id = p_event_id)
      + (SELECT count(*)::integer FROM ticket_orders WHERE door_event_id = p_event_id)
      + (SELECT count(*)::integer FROM ticket_admissions WHERE event_id = p_event_id)
      + (SELECT count(*)::integer FROM ticket_passes p JOIN ticket_products t ON t.id = p.product_id
           WHERE v_event.series_key IS NOT NULL AND t.series_key = v_event.series_key
             AND t.validity_days IS NOT NULL AND p.status = 'active'
             AND p.expires_at > v_event.start_time AND p.created_at < v_event.end_time);
END $$;

REVOKE EXECUTE ON FUNCTION public.event_attachments(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.event_attachments(uuid) TO service_role;

-- ROLLBACK:
-- CREATE OR REPLACE FUNCTION public.event_attachments(p_event_id uuid)
-- RETURNS TABLE (guests integer, role_holders integer, ticket_rows integer)
-- LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
-- BEGIN
--   IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Unauthorized'; END IF;
--   RETURN QUERY SELECT
--     (SELECT count(*)::integer FROM guest_registrations
--        WHERE event_id = p_event_id AND cancelled_at IS NULL),
--     (SELECT count(*)::integer FROM event_role_requests
--        WHERE event_id = p_event_id AND cancelled_at IS NULL AND status IN ('pending', 'approved')),
--     (SELECT count(*)::integer FROM ticket_products WHERE event_id = p_event_id)
--       + (SELECT count(*)::integer FROM ticket_orders WHERE door_event_id = p_event_id)
--       + (SELECT count(*)::integer FROM ticket_admissions WHERE event_id = p_event_id);
-- END $$;
