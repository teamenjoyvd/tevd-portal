-- ROLLBACK: re-run request_free_place from 20261201000500_2612_feat_926_writers_to_admissions.sql.
-- ============================================================
-- [2612-DEV-926] A request for a place on a full event that has no product yet
--
-- register_free_admission makes an event's free product on first use. On a
-- full event that first use is refused, and the refusal rolls the new product
-- back, so request_free_place found none and answered "not for this event".
-- It now makes the product by the same rule: only when the event (or its
-- series) has no ticket product of any kind.
-- ============================================================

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
  IF NOT FOUND THEN
    -- 926 fix: same rule as register_free_admission (906). Registering on a
    -- full event creates the free product and then rolls it back with the
    -- refusal, so the request that follows must be able to create it too.
    IF EXISTS (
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

  INSERT INTO ticket_admissions (pass_id, event_id, attendee_name, attendee_email, mode, status, admitted_via)
  VALUES (v_pass_id, p_event_id, btrim(p_name), nullif(btrim(p_email), ''), p_mode, 'waitlisted', 'registration')
  RETURNING * INTO v_admission;
  RETURN jsonb_build_object('created', true, 'admission', to_jsonb(v_admission));
END $$;
REVOKE EXECUTE ON FUNCTION public.request_free_place(uuid, text, text, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_free_place(uuid, text, text, uuid, text, text, text) TO service_role;
