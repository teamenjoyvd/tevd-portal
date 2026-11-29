-- ROLLBACK: DROP FUNCTION public.fulfill_ticket_order_v2(uuid, text, jsonb);
--           DROP INDEX public.ticket_passes_order_seq_key;
--           ALTER TABLE public.ticket_passes ADD CONSTRAINT ticket_passes_order_id_key UNIQUE (order_id);  -- fails once an order has two passes
--           ALTER TABLE public.ticket_passes DROP COLUMN order_seq;
--           ALTER TABLE public.ticket_orders DROP COLUMN attendees, DROP COLUMN quantity;
-- ============================================================
-- [2611-DEV-862] Bulk tickets: one order buys up to 20 singles for one event,
-- one pass per named person, no discount.
--
-- Backward-compatible: quantity defaults to 1 and order_seq to 1, so the
-- deployed fulfill_ticket_order (one pass) keeps working. It is dropped in a
-- later PR, once nothing calls it.
-- ============================================================

ALTER TABLE public.ticket_orders
  ADD COLUMN quantity integer NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 20),
  -- Tickets 2..quantity: [{"name": ..., "email": ...}]. Ticket 1 is the buyer's.
  ADD COLUMN attendees jsonb CHECK (attendees IS NULL OR jsonb_typeof(attendees) = 'array');

ALTER TABLE public.ticket_passes ADD COLUMN order_seq smallint NOT NULL DEFAULT 1 CHECK (order_seq BETWEEN 1 AND 20);
ALTER TABLE public.ticket_passes DROP CONSTRAINT ticket_passes_order_id_key;
-- NULLs are distinct, so complimentary and free passes (no order) are unaffected.
CREATE UNIQUE INDEX ticket_passes_order_seq_key ON public.ticket_passes (order_id, order_seq);

-- p_codes: [{"unlock_code": ..., "qr_token": ...}], at least `quantity` of them.
-- Returns the passes in order_seq order; `pass` is the buyer's (order_seq 1).
CREATE FUNCTION public.fulfill_ticket_order_v2(p_order_id uuid, p_session_id text, p_codes jsonb)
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

REVOKE EXECUTE ON FUNCTION public.fulfill_ticket_order_v2(uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fulfill_ticket_order_v2(uuid, text, jsonb) TO service_role;
