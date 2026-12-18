-- ROLLBACK: re-run, as CREATE OR REPLACE, the bodies of
--             in_person_seats_taken and ticket_admit from 20261201001400_2612_feat_948_drop_guest_registrations.sql,
--             switch_admission_mode from 20261201001600_2612_feat_958_switch_admission_mode.sql,
--             fulfill_ticket_order_v2 from 20261129001000_2611_feat_871_bulk_unnamed.sql;
--           then DROP FUNCTION public.create_ticket_order(text, text, uuid, uuid, uuid, uuid, integer, jsonb, integer, uuid, text);
--                DROP FUNCTION public.event_places_left(uuid);
--                DROP FUNCTION public.places_taken(uuid, text, uuid);
--                ALTER TABLE public.ticket_passes DROP COLUMN hold_event_id, DROP COLUMN hold_mode;
--                ALTER TABLE public.ticket_orders DROP COLUMN hold_event_id, DROP COLUMN hold_mode, DROP COLUMN hold_until;
--           Held places are then forgotten: a paid single is admitted, or refused when full, as before.
-- ============================================================
-- [2612-DEV-1078] Never sell past the places.
--
-- A single ticket is for one evening, online or in the room, chosen when buying.
-- Its place is held from the start of payment (the order, until hold_until) and
-- then by the ticket (the pass) until the ticket is used on that evening.
-- A pack holds nothing: an entry takes a place only when it is used.
-- A door purchase holds a room place while paying, then is admitted as before.
--
-- Every count of places taken goes through places_taken: admissions, plus
-- unpaid orders still within their payment window, plus unused held tickets.
--
-- Backward-compatible: new nullable columns, new functions, and the same
-- signatures for the four replaced ones. An order made by the old code has no
-- hold, so it is fulfilled exactly as before.
-- ============================================================

ALTER TABLE public.ticket_orders
  ADD COLUMN hold_event_id uuid REFERENCES public.calendar_events(id) ON DELETE SET NULL,
  ADD COLUMN hold_mode text CHECK (hold_mode IN ('online', 'in_person')),
  ADD COLUMN hold_until timestamptz,
  ADD CONSTRAINT ticket_orders_hold_check
    CHECK ((hold_event_id IS NULL) = (hold_mode IS NULL) AND (hold_mode IS NULL) = (hold_until IS NULL));

ALTER TABLE public.ticket_passes
  ADD COLUMN hold_event_id uuid REFERENCES public.calendar_events(id) ON DELETE SET NULL,
  ADD COLUMN hold_mode text CHECK (hold_mode IN ('online', 'in_person')),
  ADD CONSTRAINT ticket_passes_hold_check CHECK ((hold_event_id IS NULL) = (hold_mode IS NULL));

CREATE INDEX ticket_orders_hold_idx ON public.ticket_orders (hold_event_id) WHERE status = 'pending' AND hold_event_id IS NOT NULL;
CREATE INDEX ticket_passes_hold_idx ON public.ticket_passes (hold_event_id) WHERE hold_event_id IS NOT NULL;

-- Places taken on an event in one mode. Role holders take none.
-- p_except_pass: a held ticket being used now, so its own hold is not counted
-- against it. A held ticket stops holding once it has any admission for the
-- evening (used, moved or removed). Read-only, so SECURITY INVOKER: callers are
-- the definer functions below.
CREATE OR REPLACE FUNCTION public.places_taken(p_event_id uuid, p_mode text, p_except_pass uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT (
    (SELECT count(*) FROM ticket_admissions a
     WHERE a.event_id = p_event_id AND a.mode = p_mode
       AND a.status IN ('pending_zoom', 'active') AND a.admitted_via <> 'role')
    + coalesce((SELECT sum(o.quantity) FROM ticket_orders o
       WHERE o.hold_event_id = p_event_id AND o.hold_mode = p_mode
         AND o.status = 'pending' AND o.hold_until > now()), 0)
    + (SELECT count(*) FROM ticket_passes p
       WHERE p.hold_event_id = p_event_id AND p.hold_mode = p_mode AND p.status = 'active'
         AND p.id IS DISTINCT FROM p_except_pass
         AND NOT EXISTS (SELECT 1 FROM ticket_admissions a WHERE a.pass_id = p.id AND a.event_id = p_event_id))
  )::integer
$function$;

REVOKE ALL ON FUNCTION public.places_taken(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.places_taken(uuid, text, uuid) TO service_role;

-- Same signature as before; now counts held places too, so every caller
-- (register_free_admission, approve_event_role_request, switch_admission_mode) sees them.
CREATE OR REPLACE FUNCTION public.in_person_seats_taken(p_event_id uuid, p_exclude_registration uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT public.places_taken(p_event_id, 'in_person', NULL)
$function$;

-- Places left per mode, for the buy page. null: no limit.
CREATE OR REPLACE FUNCTION public.event_places_left(p_event_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_event public.calendar_events;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Unauthorized'; END IF;
  SELECT * INTO v_event FROM calendar_events WHERE id = p_event_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object(
    'online', CASE WHEN v_event.online_capacity IS NULL THEN NULL
                   ELSE greatest(0, v_event.online_capacity - places_taken(v_event.id, 'online', NULL)) END,
    'in_person', CASE WHEN v_event.in_person_capacity IS NULL THEN NULL
                      ELSE greatest(0, v_event.in_person_capacity - places_taken(v_event.id, 'in_person', NULL)) END);
END $function$;

-- The order, and when it holds places the check and the hold together, under the
-- same locks as ticket_admit. Raises TK008 when there are not enough places.
CREATE OR REPLACE FUNCTION public.create_ticket_order(
  p_buyer_name text,
  p_buyer_email text,
  p_buyer_profile_id uuid,
  p_share_link_id uuid,
  p_product_id uuid,
  p_door_event_id uuid,
  p_quantity integer,
  p_attendees jsonb,
  p_total_cents integer,
  p_hold_event_id uuid,
  p_hold_mode text
)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_event public.calendar_events;
  v_id uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Unauthorized'; END IF;
  IF (p_hold_event_id IS NULL) IS DISTINCT FROM (p_hold_mode IS NULL)
     OR (p_hold_mode IS NOT NULL AND p_hold_mode NOT IN ('online', 'in_person'))
     OR p_quantity IS NULL OR p_quantity < 1 THEN
    RAISE EXCEPTION 'invalid hold' USING ERRCODE = 'TK010';
  END IF;

  IF p_hold_event_id IS NOT NULL THEN
    SELECT * INTO v_event FROM calendar_events WHERE id = p_hold_event_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'event not found' USING ERRCODE = 'TK011'; END IF;
    IF p_hold_mode = 'online' THEN
      IF v_event.online_capacity IS NOT NULL
         AND p_quantity + places_taken(v_event.id, 'online', NULL) > v_event.online_capacity THEN
        RAISE EXCEPTION 'event is full' USING ERRCODE = 'TK008';
      END IF;
    ELSIF v_event.in_person_capacity IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtext('event-capacity:' || v_event.id::text));
      IF p_quantity + places_taken(v_event.id, 'in_person', NULL) > v_event.in_person_capacity THEN
        RAISE EXCEPTION 'event is full' USING ERRCODE = 'TK008';
      END IF;
    END IF;
  END IF;

  -- Stripe closes the payment at 31 minutes; the hold outlives it a little so a
  -- payment completed at the last second still finds its place.
  INSERT INTO ticket_orders
    (buyer_name, buyer_email, buyer_profile_id, share_link_id, product_id, door_event_id,
     quantity, attendees, total_cents, hold_event_id, hold_mode, hold_until)
  VALUES
    (p_buyer_name, p_buyer_email, p_buyer_profile_id, p_share_link_id, p_product_id, p_door_event_id,
     p_quantity, p_attendees, p_total_cents, p_hold_event_id, p_hold_mode,
     CASE WHEN p_hold_event_id IS NOT NULL THEN now() + interval '35 minutes' END)
  RETURNING id INTO v_id;
  RETURN v_id;
END $function$;

REVOKE ALL ON FUNCTION public.create_ticket_order(text, text, uuid, uuid, uuid, uuid, integer, jsonb, integer, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_ticket_order(text, text, uuid, uuid, uuid, uuid, integer, jsonb, integer, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.event_places_left(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.event_places_left(uuid) TO service_role;

-- fulfill_ticket_order_v2: as in 871, and a single ticket's passes keep the
-- order's hold. A pack's do not: a pack is not for one evening.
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
  v_single boolean;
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
    v_single := v_product.kind = 'single';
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
        (order_id, order_seq, product_id, holder_name, holder_email, holder_profile_id, entries_total, expires_at,
         unlock_code, qr_token, hold_event_id, hold_mode)
      VALUES (v_order.id, v_seq, v_product.id, v_name, v_email, v_profile, v_product.entries, v_expires,
              p_codes -> (v_seq - 1) ->> 'unlock_code', p_codes -> (v_seq - 1) ->> 'qr_token',
              CASE WHEN v_single THEN v_order.hold_event_id END, CASE WHEN v_single THEN v_order.hold_mode END);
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

-- ticket_admit: as in 948, with held places counted and a held ticket kept to its evening.
CREATE OR REPLACE FUNCTION public.ticket_admit(p_pass_id uuid, p_event_id uuid, p_attendees jsonb, p_mode text, p_admitted_via text, p_actor uuid, p_at timestamp with time zone)
 RETURNS SETOF ticket_admissions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  -- 1078: a single ticket bought with a held place is for that evening only.
  IF v_pass.hold_event_id IS NOT NULL AND v_pass.hold_event_id IS DISTINCT FROM v_event.id THEN
    RAISE EXCEPTION 'ticket is for another evening' USING ERRCODE = 'TK004';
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
      -- 1078: held places count too, except this ticket's own.
      IF v_event.online_capacity IS NOT NULL
         AND v_count + public.places_taken(v_event.id, 'online', v_pass.id) > v_event.online_capacity THEN
        RAISE EXCEPTION 'event is full' USING ERRCODE = 'TK008';
      END IF;
    ELSE
      v_capacity := v_event.in_person_capacity;
      IF v_capacity IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('event-capacity:' || v_event.id::text));
        IF v_count + public.places_taken(v_event.id, 'in_person', v_pass.id) > v_capacity THEN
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
END $function$;

-- switch_admission_mode: as in 958, with held places counted online (in person counts them
-- through in_person_seats_taken).
CREATE OR REPLACE FUNCTION public.switch_admission_mode(
  p_admission_id uuid,
  p_mode text,
  p_email text,
  p_zoom_ref text,
  p_join_link text,
  p_check_only boolean
)
 RETURNS ticket_admissions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_row public.ticket_admissions;
  v_event public.calendar_events;
  v_email text := nullif(lower(btrim(p_email)), '');
  v_online boolean;
  v_room boolean;
  v_no_zoom boolean;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Unauthorized'; END IF;
  IF p_mode IS NULL OR p_mode NOT IN ('online', 'in_person') THEN
    RAISE EXCEPTION 'invalid mode' USING ERRCODE = 'TK010';
  END IF;

  SELECT * INTO v_row FROM ticket_admissions WHERE id = p_admission_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'admission not found' USING ERRCODE = 'TK011'; END IF;
  -- Event first, then the row: the same lock order as ticket_admit.
  SELECT * INTO v_event FROM calendar_events WHERE id = v_row.event_id FOR UPDATE;
  SELECT * INTO v_row FROM ticket_admissions WHERE id = p_admission_id FOR UPDATE;

  -- A place someone holds, booked ahead, not yet used at the door, not a role.
  IF v_row.status NOT IN ('pending_zoom', 'active') OR v_row.admitted_via NOT IN ('registration', 'code', 'admin')
     OR v_row.checked_in_at IS NOT NULL OR v_row.mode = p_mode THEN
    RAISE EXCEPTION 'place cannot switch' USING ERRCODE = 'TK010';
  END IF;
  IF v_event.cancelled_at IS NOT NULL OR v_event.tickets_cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'session is cancelled' USING ERRCODE = 'TK003';
  END IF;
  IF now() >= v_event.start_time THEN
    RAISE EXCEPTION 'event has started' USING ERRCODE = 'TK006';
  END IF;

  -- The event must offer the mode (lib/server/tickets/flow.ts attendModes).
  v_online := v_event.source::text = 'zoom' OR v_event.zoom_event_ref IS NOT NULL OR coalesce(btrim(v_event.meeting_url), '') <> '';
  v_room := coalesce(btrim(v_event.location), '') <> '' OR v_event.in_person_capacity IS NOT NULL;
  IF (p_mode = 'online' AND NOT v_online) OR (p_mode = 'in_person' AND NOT v_room) THEN
    RAISE EXCEPTION 'event does not offer this mode' USING ERRCODE = 'TK010';
  END IF;

  IF p_mode = 'online' THEN
    v_email := coalesce(v_email, lower(btrim(v_row.attendee_email)));
    IF v_email IS NULL THEN RAISE EXCEPTION 'online needs an email' USING ERRCODE = 'TK010'; END IF;
    IF EXISTS (
      SELECT 1 FROM ticket_admissions t
      WHERE t.event_id = v_event.id AND t.id <> v_row.id AND t.mode = 'online'
        AND t.status IN ('pending_zoom', 'active') AND lower(t.attendee_email) = v_email
    ) THEN
      RAISE EXCEPTION 'online email already admitted' USING ERRCODE = 'TK009';
    END IF;
    -- 1078: held places count too.
    IF v_event.online_capacity IS NOT NULL
       AND 1 + public.places_taken(v_event.id, 'online', NULL) > v_event.online_capacity THEN
      RAISE EXCEPTION 'event is full' USING ERRCODE = 'TK008';
    END IF;
  ELSIF v_event.in_person_capacity IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('event-capacity:' || v_event.id::text));
    IF 1 + public.in_person_seats_taken(v_event.id, NULL) > v_event.in_person_capacity THEN
      RAISE EXCEPTION 'event is full' USING ERRCODE = 'TK008';
    END IF;
  END IF;

  IF p_check_only THEN RETURN NULL; END IF;

  v_no_zoom := v_event.source::text <> 'zoom' AND v_event.zoom_event_ref IS NULL;
  IF p_mode = 'online' AND NOT v_no_zoom AND (p_zoom_ref IS NULL OR p_join_link IS NULL) THEN
    RAISE EXCEPTION 'a Zoom event needs the registration' USING ERRCODE = 'TK010';
  END IF;

  IF p_mode = 'online' THEN
    UPDATE ticket_admissions SET
      mode = 'online',
      status = 'active',
      attendee_email = v_email,
      zoom_ref = CASE WHEN v_no_zoom THEN NULL ELSE p_zoom_ref END,
      zoom_join_link = CASE WHEN v_no_zoom THEN nullif(btrim(v_event.meeting_url), '') ELSE p_join_link END
    WHERE id = v_row.id
    RETURNING * INTO v_row;
  ELSE
    -- zoom_ref stays until the caller has cancelled it in Zoom; the link dies now.
    UPDATE ticket_admissions SET
      mode = 'in_person',
      status = 'active',
      zoom_join_link = NULL,
      device_token_hash = NULL,
      device_claimed_at = NULL
    WHERE id = v_row.id
    RETURNING * INTO v_row;
  END IF;
  RETURN v_row;
END $function$;
