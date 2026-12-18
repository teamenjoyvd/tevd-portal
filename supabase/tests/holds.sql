-- 2612-DEV-1078: a single ticket holds its place from the start of payment until
-- it is used; a pack holds none; nothing is sold past the places.
-- Run by scripts/test-ticket-sql.mjs inside BEGIN ... ROLLBACK.
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);

CREATE FUNCTION pg_temp.ok(p_label text, p_cond boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'FAIL: %', p_label; END IF;
  RAISE NOTICE 'ok %', p_label;
END $$;
CREATE FUNCTION pg_temp.fails(p_label text, p_code text, p_sql text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_got text := 'no error';
BEGIN
  BEGIN EXECUTE p_sql; EXCEPTION WHEN OTHERS THEN v_got := SQLSTATE; END;
  IF v_got <> p_code THEN RAISE EXCEPTION 'FAIL: % (expected %, got %)', p_label, p_code, v_got; END IF;
  RAISE NOTICE 'ok %', p_label;
END $$;

-- Tonight (live, so codes and the door work) and next week, two places each way.
CREATE TEMP TABLE f AS
  WITH t AS (INSERT INTO calendar_events (title, start_time, end_time, week_number, source, series_key, location, online_capacity, in_person_capacity)
             VALUES ('hold tonight', now() - interval '1 hour', now() + interval '1 hour', 1, 'zoom', 'hold1078', 'Sofia', 2, 2) RETURNING id),
       n AS (INSERT INTO calendar_events (title, start_time, end_time, week_number, source, series_key, location, online_capacity, in_person_capacity)
             VALUES ('hold next', now() + interval '7 days', now() + interval '7 days 2 hours', 1, 'zoom', 'hold1078', 'Sofia', 2, 2) RETURNING id),
       s AS (INSERT INTO ticket_products (kind, series_key, price_cents, entries, validity_days) VALUES ('single', 'hold1078', 500, 1, 60) RETURNING id),
       p AS (INSERT INTO ticket_products (kind, series_key, price_cents, entries, validity_days) VALUES ('pack', 'hold1078', 2500, 5, 60) RETURNING id)
  SELECT (SELECT id FROM t) AS tonight, (SELECT id FROM n) AS next_ev, (SELECT id FROM s) AS single, (SELECT id FROM p) AS pack;

CREATE FUNCTION pg_temp.order_(p_product uuid, p_qty int, p_mode text, p_email text DEFAULT 'buyer@example.com') RETURNS uuid LANGUAGE sql AS $$
  SELECT create_ticket_order('Buyer', p_email, NULL, NULL, p_product, NULL, p_qty,
    CASE WHEN p_qty > 1 THEN (SELECT jsonb_agg('null'::jsonb) FROM generate_series(2, p_qty)) END,
    500 * p_qty, CASE WHEN p_mode IS NULL THEN NULL ELSE (SELECT tonight FROM f) END, p_mode) $$;
CREATE FUNCTION pg_temp.pay(p_order uuid) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_qty int;
BEGIN
  UPDATE ticket_orders SET stripe_checkout_session_id = 'cs_' || p_order WHERE id = p_order RETURNING quantity INTO v_qty;
  RETURN (fulfill_ticket_order_v2(p_order, 'cs_' || p_order,
    (SELECT jsonb_agg(jsonb_build_object('unlock_code', gen_random_uuid()::text, 'qr_token', gen_random_uuid()::text)) FROM generate_series(1, v_qty)))
    -> 'pass' ->> 'id')::uuid;
END $$;
CREATE FUNCTION pg_temp.left_(p_mode text) RETURNS int LANGUAGE sql AS $$
  SELECT (event_places_left((SELECT tonight FROM f)) ->> p_mode)::int $$;
CREATE FUNCTION pg_temp.use(p_pass uuid, p_event uuid, p_mode text, p_email text DEFAULT 'ann@example.com') RETURNS int LANGUAGE sql AS $$
  SELECT count(*)::int FROM redeem_pass_entries(p_pass, p_event, jsonb_build_array(jsonb_build_object('name', 'Ann', 'email', p_email)),
    p_mode, CASE WHEN p_mode = 'online' THEN 'code' ELSE 'qr' END, NULL) $$;

SELECT pg_temp.ok('starts with two places each way', pg_temp.left_('online') = 2 AND pg_temp.left_('in_person') = 2);

-- Paying holds the place.
CREATE TEMP TABLE o AS SELECT pg_temp.order_(single, 1, 'in_person') AS room1 FROM f;
SELECT pg_temp.ok('an unpaid single holds its room place', pg_temp.left_('in_person') = 1);
SELECT pg_temp.ok('in_person_seats_taken counts the hold', in_person_seats_taken(tonight, NULL) = 1) FROM f;
SELECT pg_temp.fails('two more do not fit', 'TK008', format('SELECT pg_temp.order_(%L, 2, ''in_person'')', single)) FROM f;
ALTER TABLE o ADD COLUMN room2 uuid;
UPDATE o SET room2 = pg_temp.order_((SELECT single FROM f), 1, 'in_person');
SELECT pg_temp.ok('the last place is held', pg_temp.left_('in_person') = 0);
SELECT pg_temp.fails('a full room sells no more singles', 'TK008', format('SELECT pg_temp.order_(%L, 1, ''in_person'')', single)) FROM f;
SELECT pg_temp.ok('online is apart', pg_temp.left_('online') = 2);

-- A pack holds nothing, so it still sells, and its order holds no place.
ALTER TABLE o ADD COLUMN pack1 uuid;
UPDATE o SET pack1 = pg_temp.order_((SELECT pack FROM f), 1, NULL);
SELECT pg_temp.ok('a pack sells when the room is full, and holds nothing',
  (SELECT hold_event_id IS NULL AND hold_until IS NULL FROM ticket_orders WHERE id = pack1) AND pg_temp.left_('in_person') = 0) FROM o;

-- A payment that never happens gives the place back.
UPDATE ticket_orders SET status = 'expired' WHERE id = (SELECT room2 FROM o);
SELECT pg_temp.ok('an expired order holds nothing', pg_temp.left_('in_person') = 1);
UPDATE ticket_orders SET status = 'pending', hold_until = now() - interval '1 second' WHERE id = (SELECT room2 FROM o);
SELECT pg_temp.ok('nor does one past its payment window', pg_temp.left_('in_person') = 1);
UPDATE ticket_orders SET hold_until = now() + interval '30 minutes' WHERE id = (SELECT room2 FROM o);

-- Paid: the ticket keeps the place until it is used.
CREATE TEMP TABLE pp AS SELECT pg_temp.pay(room1) AS single1, pg_temp.pay(pack1) AS pack1 FROM o;
SELECT pg_temp.ok('the single ticket holds the room place for tonight',
  (SELECT hold_event_id = (SELECT tonight FROM f) AND hold_mode = 'in_person' FROM ticket_passes WHERE id = single1)
  AND pg_temp.left_('in_person') = 0) FROM pp;
SELECT pg_temp.ok('the pack ticket holds nothing', (SELECT hold_event_id IS NULL AND hold_mode IS NULL FROM ticket_passes WHERE id = pack1)) FROM pp;

-- The door: a pack entry needs a free place; the held single walks in.
SELECT pg_temp.fails('a pack entry finds the room full', 'TK008', format('SELECT pg_temp.use(%L, %L, ''in_person'')', pack1, (SELECT tonight FROM f))) FROM pp;
SELECT pg_temp.fails('a held single is for its own evening only', 'TK004', format('SELECT pg_temp.use(%L, %L, ''in_person'')', single1, (SELECT next_ev FROM f))) FROM pp;
SELECT pg_temp.ok('the held single gets in on a full room', pg_temp.use(single1, (SELECT tonight FROM f), 'in_person') = 1) FROM pp;
SELECT pg_temp.ok('and its hold turns into the admission, not a second place',
  places_taken((SELECT tonight FROM f), 'in_person', NULL) = 2 AND pg_temp.left_('in_person') = 0) FROM pp;

-- Online: a held single keeps one of the two online places.
ALTER TABLE pp ADD COLUMN online1 uuid;
UPDATE pp SET online1 = pg_temp.pay(pg_temp.order_((SELECT single FROM f), 1, 'online', 'olga@example.com'));
SELECT pg_temp.ok('a paid online single holds an online place', pg_temp.left_('online') = 1);
SELECT pg_temp.ok('a pack entry takes the other one', pg_temp.use(pack1, (SELECT tonight FROM f), 'online', 'pat@example.com') = 1) FROM pp;
SELECT pg_temp.fails('online is now full for a pack', 'TK008',
  format('SELECT pg_temp.use(%L, %L, ''online'', ''pia@example.com'')', pack1, (SELECT tonight FROM f))) FROM pp;
SELECT pg_temp.fails('and for a new single', 'TK008', format('SELECT pg_temp.order_(%L, 1, ''online'')', single)) FROM f;
SELECT pg_temp.ok('the held online single still gets in', pg_temp.use(online1, (SELECT tonight FROM f), 'online', 'olga@example.com') = 1) FROM pp;

-- A void ticket gives its place back.
ALTER TABLE pp ADD COLUMN online2 uuid;
UPDATE ticket_admissions SET status = 'revoked' WHERE pass_id = (SELECT pack1 FROM pp) AND mode = 'online';
UPDATE pp SET online2 = pg_temp.pay(pg_temp.order_((SELECT single FROM f), 1, 'online', 'otto@example.com'));
SELECT pg_temp.ok('online full again with a held single', pg_temp.left_('online') = 0);
UPDATE ticket_passes SET status = 'void' WHERE id = (SELECT online2 FROM pp);
SELECT pg_temp.ok('voiding it frees the place', pg_temp.left_('online') = 1);

-- Only the service role may hold or read places.
SELECT set_config('request.jwt.claims', '{}', true);
SELECT pg_temp.fails('a claim-less hold is refused', 'P0001', format('SELECT pg_temp.order_(%L, 1, ''online'')', single)) FROM f;
SELECT pg_temp.fails('a claim-less places read is refused', 'P0001', format('SELECT event_places_left(%L)', tonight)) FROM f;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
