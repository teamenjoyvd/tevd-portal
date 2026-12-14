-- ROLLBACK:
--   Re-run the bp_log_step definition in 20261213000300_2612_feat_1028_bp_journey.sql
--   (the same function without the flood check).
-- ============================================================
-- [2612-DEV-1028] /bp page steps: the flood check moves into bp_log_step
--
-- The page's steps (opened, form started, Join pressed, page errors) were
-- limited per IP by the route calling consume_rate_limit first, then logging:
-- two round trips per beacon. In the dev server two awaited database calls per
-- beacon left later pages failing to render, and one call is cheaper anyway.
-- The same limit (200 an hour per IP, bucket bp-step:<ip>) now runs here, for
-- page steps only: the server's own steps are already limited at registration.
-- Same signature, so the deployed route keeps working.
-- ============================================================

CREATE OR REPLACE FUNCTION public.bp_log_step(
  p_step text, p_event uuid, p_ip text, p_user_agent text, p_device uuid,
  p_code text, p_result text, p_error text, p_admission uuid
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_lead   uuid;
  v_device uuid;
  v_link   uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;
  IF p_step IN ('opened', 'form_started', 'join_pressed', 'page_error')
     AND NOT public.consume_rate_limit('bp-step:' || coalesce(p_ip, 'unknown'), 3600000, 200) THEN
    RETURN;
  END IF;
  IF p_device IS NOT NULL THEN
    UPDATE public.bp_devices SET last_seen_at = now() WHERE id = p_device RETURNING id, lead_id INTO v_device, v_lead;
  END IF;
  IF p_code IS NOT NULL THEN
    SELECT profile_id INTO v_link FROM public.member_bp_links WHERE code = p_code;
  END IF;
  INSERT INTO public.bp_journey (event_id, lead_id, device_id, visitor_hash, link_profile_id, step, result, error_code, admission_id)
  VALUES (p_event, v_lead, v_device, private.bp_visitor_hash(p_ip, p_user_agent), v_link, p_step,
          left(p_result, 40), left(p_error, 80), p_admission);
END $$;
REVOKE ALL ON FUNCTION public.bp_log_step(text, uuid, text, text, uuid, text, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bp_log_step(text, uuid, text, text, uuid, text, text, text, uuid) TO service_role;
