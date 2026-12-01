-- 2612-DEV-937: private.journey_rows_all: what each place earned, and who may
-- read the view. Stages are tested in journey.sql, which now reads it through
-- journey_rows. Run by scripts/test-ticket-sql.mjs inside BEGIN ... ROLLBACK.
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);

CREATE FUNCTION pg_temp.ok(p_label text, p_cond boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'FAIL: %', p_label; END IF;
  RAISE NOTICE 'ok %', p_label;
END $$;

CREATE FUNCTION pg_temp.event(p_title text) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO calendar_events (title, start_time, end_time, week_number, source, series_key)
  VALUES (p_title, now() - interval '2 hours', now() - interval '1 hour', 1, 'portal', 'rv-series') RETURNING id $$;
CREATE TEMP TABLE ev AS SELECT pg_temp.event('rv one') AS e1, pg_temp.event('rv two') AS e2;

INSERT INTO ticket_products (kind, event_id, price_cents, entries) SELECT 'single', e1, 1000, 1 FROM ev;
INSERT INTO ticket_products (kind, series_key, price_cents, entries, validity_days) VALUES ('pack', 'rv-series', 4000, 4, 60);
INSERT INTO ticket_products (kind, event_id, price_cents, entries) SELECT 'free_registration', e1, 0, 1 FROM ev;
CREATE FUNCTION pg_temp.prod(p_kind text) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM ticket_products WHERE kind = p_kind AND (event_id IN (SELECT e1 FROM ev) OR series_key = 'rv-series') $$;

CREATE FUNCTION pg_temp.order(p_kind text, p_total integer, p_status text DEFAULT 'paid', p_qty integer DEFAULT 1) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO ticket_orders (buyer_name, buyer_email, product_id, status, total_cents, quantity)
  VALUES ('Buyer', 'buyer@example.com', pg_temp.prod(p_kind), p_status, p_total, p_qty) RETURNING id $$;
CREATE FUNCTION pg_temp.pass(p_kind text, p_order uuid, p_entries integer, p_seq integer DEFAULT 1) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO ticket_passes (product_id, order_id, order_seq, holder_name, holder_email, entries_total, expires_at, unlock_code, qr_token, status)
  VALUES (pg_temp.prod(p_kind), p_order, p_seq, 'Holder', 'holder@example.com', p_entries, now() + interval '30 days',
          gen_random_uuid()::text, gen_random_uuid()::text, 'active') RETURNING id $$;
CREATE FUNCTION pg_temp.adm(p_pass uuid, p_event uuid, p_name text, p_status text DEFAULT 'active') RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO ticket_admissions (pass_id, event_id, attendee_name, mode, status, admitted_via)
  VALUES (p_pass, p_event, p_name, 'in_person', p_status, 'registration') RETURNING id $$;

-- A single ticket; a pack of 4 used twice; two singles in one order; an
-- unpaid order; a comp pass; a free place; a revoked place.
CREATE TEMP TABLE o AS SELECT
  pg_temp.order('single', 1000) AS single,
  pg_temp.order('pack', 4000) AS pack,
  pg_temp.order('single', 2000, 'paid', 2) AS pair,
  pg_temp.order('single', 1000, 'pending') AS unpaid,
  pg_temp.order('single', 1000) AS revoked;
CREATE TEMP TABLE p AS SELECT
  pg_temp.pass('single', single, 1) AS single,
  pg_temp.pass('pack', pack, 4) AS pack,
  pg_temp.pass('single', pair, 1) AS pair1,
  pg_temp.pass('single', pair, 1, 2) AS pair2,
  pg_temp.pass('single', unpaid, 1) AS unpaid,
  pg_temp.pass('single', NULL, 1) AS comp,
  pg_temp.pass('free_registration', NULL, 1) AS free,
  pg_temp.pass('single', revoked, 1) AS revoked
FROM o;
SELECT pg_temp.adm(single, e1, 'Single'), pg_temp.adm(pack, e1, 'Pack one'), pg_temp.adm(pack, e2, 'Pack two'),
       pg_temp.adm(pair1, e1, 'Pair'), pg_temp.adm(unpaid, e1, 'Unpaid'), pg_temp.adm(comp, e1, 'Comp'),
       pg_temp.adm(free, e1, 'Free'), pg_temp.adm(revoked, e1, 'Revoked', 'revoked')
FROM p, ev;

CREATE FUNCTION pg_temp.earned(p_name text) RETURNS numeric LANGUAGE sql AS $$
  SELECT revenue_cents FROM private.journey_rows_all WHERE name = p_name $$;

SELECT pg_temp.ok('a single ticket earns its price', pg_temp.earned('Single') = 1000);
SELECT pg_temp.ok('each pack entry used earns price / entries', pg_temp.earned('Pack one') = 1000 AND pg_temp.earned('Pack two') = 1000);
SELECT pg_temp.ok('two tickets in one order: each earns half the order', pg_temp.earned('Pair') = 1000);
SELECT pg_temp.ok('an unpaid order earns nothing', pg_temp.earned('Unpaid') = 0);
SELECT pg_temp.ok('a comp pass earns nothing', pg_temp.earned('Comp') = 0);
SELECT pg_temp.ok('a free place earns nothing', pg_temp.earned('Free') = 0);
SELECT pg_temp.ok('a revoked place earns nothing', pg_temp.earned('Revoked') = 0);
SELECT pg_temp.ok('the view names the order', (SELECT order_id FROM private.journey_rows_all WHERE name = 'Pack one') = (SELECT pack FROM o));

-- A partial refund lowers every entry evenly; a full one leaves nothing.
UPDATE ticket_orders SET refunded_cents = 1000, refunded_at = now() WHERE id = (SELECT pack FROM o);
SELECT pg_temp.ok('a partial refund is shared by every entry', pg_temp.earned('Pack one') = 750 AND pg_temp.earned('Pack two') = 750);
UPDATE ticket_orders SET refunded_cents = 1000 WHERE id = (SELECT single FROM o);
SELECT pg_temp.ok('a full refund earns nothing', pg_temp.earned('Single') = 0);

-- Prepaid: what the pack's unused entries still hold (stats read it this way).
SELECT pg_temp.ok('two unused pack entries hold half the net as prepaid',
  (SELECT (o2.total_cents - o2.refunded_cents) - SUM(j.revenue_cents)
     FROM private.journey_rows_all j JOIN ticket_orders o2 ON o2.id = j.order_id
    WHERE j.order_id = (SELECT pack FROM o) GROUP BY o2.total_cents, o2.refunded_cents) = 1500);

-- journey_rows is the view, filtered to one event.
SELECT pg_temp.ok('journey_rows returns the view''s rows for the event',
  (SELECT array_agg(id ORDER BY id) FROM journey_rows((SELECT e1 FROM ev)))
  = (SELECT array_agg(id ORDER BY id) FROM private.journey_rows_all WHERE event_id = (SELECT e1 FROM ev)));

-- Nobody but the database reads the view.
SELECT pg_temp.ok('anon cannot read the view', NOT has_table_privilege('anon', 'private.journey_rows_all', 'SELECT'));
SELECT pg_temp.ok('authenticated cannot read the view', NOT has_table_privilege('authenticated', 'private.journey_rows_all', 'SELECT'));
SELECT pg_temp.ok('nor reach its schema', NOT has_schema_privilege('authenticated', 'private', 'USAGE') AND NOT has_schema_privilege('anon', 'private', 'USAGE'));
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM 1 FROM private.journey_rows_all LIMIT 1;
  RAISE EXCEPTION 'FAIL: authenticated read the view';
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'ok authenticated is refused (permission denied)';
END $$;
RESET ROLE;

-- 2612-DEV-939: the hub export reads the same view, plus product and refund.
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
CREATE TEMP TABLE hx AS SELECT * FROM hub_export_rows((SELECT e1 FROM ev));
SELECT pg_temp.ok('the export has every place on the event', (SELECT count(*) FROM hx) = (SELECT count(*) FROM private.journey_rows_all WHERE event_id = (SELECT e1 FROM ev)));
SELECT pg_temp.ok('the export names the product', (SELECT product_kind FROM hx WHERE name = 'Pack one') = 'pack' AND (SELECT product_kind FROM hx WHERE name = 'Free') = 'free_registration');
SELECT pg_temp.ok('the export carries the view''s revenue and the order''s refund',
  (SELECT revenue_cents FROM hx WHERE name = 'Pack one') = 750 AND (SELECT refunded_cents FROM hx WHERE name = 'Pack one') = 1000
  AND (SELECT order_total_cents FROM hx WHERE name = 'Pack one') = 4000);
SELECT pg_temp.ok('a comp pass has no order', (SELECT order_id FROM hx WHERE name = 'Comp') IS NULL);
SELECT set_config('request.jwt.claims', '{"role":"authenticated"}', true);
DO $$
BEGIN
  PERFORM hub_export_rows(gen_random_uuid());
  RAISE EXCEPTION 'FAIL: authenticated ran the export';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM NOT LIKE '%service_role only%' THEN RAISE; END IF;
  RAISE NOTICE 'ok the export is service_role only';
END $$;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT pg_temp.ok('clients cannot execute the export', NOT has_function_privilege('authenticated', 'public.hub_export_rows(uuid)', 'EXECUTE'));
