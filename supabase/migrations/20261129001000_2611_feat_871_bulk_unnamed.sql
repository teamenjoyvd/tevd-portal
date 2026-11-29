-- ROLLBACK: re-run the CREATE FUNCTION public.fulfill_ticket_order_v2 body of
--           20261129000900_2611_feat_862_bulk_tickets.sql as CREATE OR REPLACE.
--           Orders paid meanwhile keep their passes; an unpaid order with a null
--           attendee then fails fulfilment with TK010 and is fulfilled once this
--           migration is back.
-- ============================================================
-- [2611-DEV-871] Bulk tickets: names are optional. A null in ticket_orders.attendees
-- is an unnamed ticket: its pass is held by the buyer, who forwards it.
--
-- Backward-compatible: same signature, and orders without a null element are
-- fulfilled exactly as before.
-- ============================================================

-- p_codes: [{"unlock_code": ..., "qr_token": ...}], at least `quantity` of them.
-- attendees: tickets 2..quantity, each {"name": ..., "email": ...} or null.
-- Returns the passes in order_seq order; `pass` is the buyer's (order_seq 1).
CREATE OR REPLACE FUNCTION public.fulfill_ticket_order_v2(p_order_id uuid, p_session_id text, p_codes jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_order public.ticket_orders;
  v_product public.ticket_products;
  v_first public.ticket_passes;
  v_just boolean;
  v_expires timestamptz;
  v_door uuid;
  v_door_error text;
  v_seq int;
  v_name text;
  v_email text;
  v_profile uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Unauthorized'; END IF;
  IF jsonb_typeof(p_codes) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'codes must be an array' USING ERRCODE = 'TK010';
  END IF;

  UPDATE ticket_orders SET status = 'paid', fulfilled_at = now()
  WHERE id = p_order_id AND stripe_checkout_session_id = p_session_id AND status IN ('pending', 'expired')
  RETURNING * INTO v_order;
  v_just := FOUND;

  IF v_just THEN
    IF jsonb_array_length(p_codes) < v_order.quantity
       OR jsonb_array_length(coalesce(v_order.attendees, '[]'::jsonb)) <> v_order.quantity - 1 THEN
      RAISE EXCEPTION 'codes or attendees do not match the quantity' USING ERRCODE = 'TK010';
    END IF;
    SELECT * INTO v_product FROM ticket_products WHERE id = v_order.product_id;
    IF v_product.validity_days IS NOT NULL THEN
      v_expires := now() + make_interval(days => v_product.validity_days);
    ELSE
      SELECT end_time + interval '30 minutes' INTO v_expires FROM calendar_events WHERE id = v_product.event_id;
    END IF;

    FOR v_seq IN 1..v_order.quantity LOOP
      IF v_seq = 1 THEN
        v_name := v_order.buyer_name; v_email := v_order.buyer_email; v_profile := v_order.buyer_profile_id;
      ELSIF jsonb_typeof(v_order.attendees -> (v_seq - 2)) = 'null' THEN
        -- 2611-DEV-871: an unnamed ticket is the buyer's to forward. The code is
        -- the ticket: whoever enters it joins under their own name.
        v_name := v_order.buyer_name; v_email := v_order.buyer_email; v_profile := v_order.buyer_profile_id;
      ELSE
        v_name := btrim(v_order.attendees -> (v_seq - 2) ->> 'name');
        v_email := btrim(v_order.attendees -> (v_seq - 2) ->> 'email');
        v_profile := NULL;
        IF coalesce(v_name, '') = '' OR coalesce(v_email, '') = '' THEN
          RAISE EXCEPTION 'attendee without a name or email' USING ERRCODE = 'TK010';
        END IF;
      END IF;
      INSERT INTO ticket_passes
        (order_id, order_seq, product_id, holder_name, holder_email, holder_profile_id, entries_total, expires_at, unlock_code, qr_token)
      VALUES (v_order.id, v_seq, v_product.id, v_name, v_email, v_profile, v_product.entries, v_expires,
              p_codes -> (v_seq - 1) ->> 'unlock_code', p_codes -> (v_seq - 1) ->> 'qr_token');
    END LOOP;

    SELECT * INTO v_first FROM ticket_passes WHERE order_id = v_order.id AND order_seq = 1;
    IF v_order.door_event_id IS NOT NULL THEN
      -- The money is taken: a refused admission must not undo the pass.
      BEGIN
        SELECT a.id INTO v_door FROM ticket_admit(
          v_first.id, v_order.door_event_id,
          jsonb_build_array(jsonb_build_object('name', v_order.buyer_name)),
          'in_person', 'door_purchase', NULL, v_order.created_at) a;
      EXCEPTION WHEN OTHERS THEN
        IF SQLSTATE NOT LIKE 'TK%' THEN RAISE; END IF;
        v_door_error := SQLSTATE;
      END;
    END IF;
  ELSE
    SELECT p.* INTO v_first FROM ticket_passes p JOIN ticket_orders o ON o.id = p.order_id
    WHERE o.id = p_order_id AND o.stripe_checkout_session_id = p_session_id AND p.order_seq = 1;
    IF NOT FOUND THEN RAISE EXCEPTION 'order not found' USING ERRCODE = 'TK011'; END IF;
    SELECT id INTO v_door FROM ticket_admissions WHERE pass_id = v_first.id AND admitted_via = 'door_purchase';
  END IF;

  RETURN jsonb_build_object(
    'just_fulfilled', v_just,
    'pass', to_jsonb(v_first),
    'passes', (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.order_seq) FROM ticket_passes p WHERE p.order_id = p_order_id),
    'door_admission_id', v_door,
    'door_error', v_door_error);
END $$;
