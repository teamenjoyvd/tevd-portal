-- 2612-DEV-940: /admin/stats numbers. Each event's row must agree with the
-- event's own journey_rows, weeks are Sofia weeks from Monday, and only the
-- service role may ask. Run by scripts/test-ticket-sql.mjs inside BEGIN ... ROLLBACK.
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);

CREATE FUNCTION pg_temp.ok(p_label text, p_cond boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'FAIL: %', p_label; END IF;
  RAISE NOTICE 'ok %', p_label;
END $$;

INSERT INTO profiles (clerk_id, first_name, last_name, role, abo_number) VALUES
  ('st-sam', 'Sam', 'Sharer', 'member', '9400001'),
  ('st-kim', 'Kim', 'Sharer', 'member', '9400002');
CREATE FUNCTION pg_temp.pid(p text) RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM profiles WHERE clerk_id = p $$;

CREATE FUNCTION pg_temp.event(p_title text, p_start timestamptz) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO calendar_events (title, start_time, end_time, week_number, source, series_key)
  VALUES (p_title, p_start, p_start + interval '1 hour', 1, 'portal', 'st-series') RETURNING id $$;
-- Sunday 23:30 UTC is Monday 01:30 in Sofia: the week of 30.11, not 23.11.
CREATE TEMP TABLE ev AS SELECT
  pg_temp.event('st past', '2026-11-29 23:30:00+00') AS past,
  pg_temp.event('st later', '2026-11-29 20:00:00+00') AS sunday,
  pg_temp.event('st future', now() + interval '3 days') AS future;

INSERT INTO ticket_products (kind, event_id, price_cents, entries) SELECT 'free_registration', past, 0, 1 FROM ev;
INSERT INTO ticket_products (kind, series_key, price_cents, entries, validity_days) VALUES ('pack', 'st-series', 4000, 4, 60);
CREATE FUNCTION pg_temp.prod(p_kind text) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM ticket_products WHERE kind = p_kind AND (event_id IN (SELECT past FROM ev) OR series_key = 'st-series') $$;

INSERT INTO event_share_links (event_id, profile_id, token, share_method)
  SELECT past, pg_temp.pid('st-sam'), 'st-sam-link', 'clipboard' FROM ev
  UNION ALL SELECT future, pg_temp.pid('st-kim'), 'st-kim-link', 'clipboard' FROM ev;
CREATE FUNCTION pg_temp.link(p text) RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM event_share_links WHERE token = p $$;
INSERT INTO share_link_visits (link_id, visit_day, visitor_hash, owner_id, profile_id, opens, visitors) VALUES
  (pg_temp.link('st-sam-link'), '2026-11-28', 'g1', pg_temp.pid('st-sam'), NULL, 3, 1),
  (pg_temp.link('st-sam-link'), '2026-11-29', 'g1', pg_temp.pid('st-sam'), NULL, 1, 1),
  (pg_temp.link('st-sam-link'), '2026-11-29', 'm1', pg_temp.pid('st-sam'), pg_temp.pid('st-kim'), 1, 1),
  (pg_temp.link('st-sam-link'), '2026-11-28', 'm2', pg_temp.pid('st-sam'), pg_temp.pid('st-kim'), 1, 1),
  (pg_temp.link('st-sam-link'), '2025-01-01', 'day', pg_temp.pid('st-sam'), NULL, 9, 5);

CREATE FUNCTION pg_temp.pass(p_kind text, p_order uuid, p_entries integer) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO ticket_passes (product_id, order_id, order_seq, holder_name, holder_email, entries_total, expires_at, unlock_code, qr_token, status)
  VALUES (pg_temp.prod(p_kind), p_order, 1, 'Holder', 'holder@example.com', p_entries, now() + interval '30 days',
          gen_random_uuid()::text, gen_random_uuid()::text, 'active') RETURNING id $$;
CREATE FUNCTION pg_temp.adm(p_pass uuid, p_event uuid, p_name text, p_mode text, p_status text DEFAULT 'active',
                            p_link uuid DEFAULT NULL, p_in timestamptz DEFAULT NULL, p_minutes integer DEFAULT NULL) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO ticket_admissions (pass_id, event_id, attendee_name, attendee_email, mode, status, admitted_via, share_link_id, attended_online_at, participated_minutes)
  VALUES (p_pass, p_event, p_name, lower(p_name) || '@example.com', p_mode, p_status, 'registration', p_link, p_in, p_minutes) RETURNING id $$;

CREATE FUNCTION pg_temp.pack_order() RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO ticket_orders (buyer_name, buyer_email, product_id, status, total_cents, quantity)
  VALUES ('Buyer', 'buyer@example.com', pg_temp.prod('pack'), 'paid', 4000, 1) RETURNING id $$;
CREATE TEMP TABLE o AS SELECT pg_temp.pack_order() AS pack;
CREATE TEMP TABLE p AS SELECT pg_temp.pass('pack', pack, 4) AS pack FROM o;

-- past: a pack entry that participated (via Sam's link), a free place in the
-- meeting only, a free no-show, a cancelled place, a request still waiting.
SELECT pg_temp.adm((SELECT pack FROM p), past, 'Pack', 'online', 'active', pg_temp.link('st-sam-link'), '2026-11-29 23:31:00+00'::timestamptz, 40) FROM ev;
SELECT pg_temp.adm(pg_temp.pass('free_registration', NULL, 1), past, 'Brief', 'online', 'active', pg_temp.link('st-sam-link'), '2026-11-29 23:35:00+00'::timestamptz, 3) FROM ev;
SELECT pg_temp.adm(pg_temp.pass('free_registration', NULL, 1), past, 'Absent', 'in_person') FROM ev;
SELECT pg_temp.adm(pg_temp.pass('free_registration', NULL, 1), past, 'Gone', 'in_person', 'revoked', pg_temp.link('st-sam-link')) FROM ev;
SELECT pg_temp.adm(pg_temp.pass('free_registration', NULL, 1), past, 'Waiting', 'in_person', 'waitlisted') FROM ev;
-- future: one place, not a no-show yet.
SELECT pg_temp.adm(pg_temp.pass('free_registration', NULL, 1), future, 'Soon', 'online', 'active', pg_temp.link('st-kim-link')) FROM ev;

CREATE TEMP TABLE s AS SELECT * FROM attendance_stats('2026-11-01', now() + interval '30 days');
CREATE FUNCTION pg_temp.row(p_id uuid) RETURNS s LANGUAGE sql AS $$ SELECT * FROM s WHERE event_id = p_id $$;

SELECT pg_temp.ok('an event with places or links is listed; one with neither is not',
  (SELECT count(*) FROM s WHERE event_id IN (SELECT past FROM ev UNION ALL SELECT future FROM ev)) = 2
  AND NOT EXISTS (SELECT 1 FROM s WHERE event_id = (SELECT sunday FROM ev)));
SELECT pg_temp.ok('registered leaves out cancelled and waiting', (pg_temp.row((SELECT past FROM ev))).registered = 3);
SELECT pg_temp.ok('online and in person split the registered',
  (pg_temp.row((SELECT past FROM ev))).online = 2 AND (pg_temp.row((SELECT past FROM ev))).in_person = 1);
SELECT pg_temp.ok('in the meeting and participated',
  (pg_temp.row((SELECT past FROM ev))).in_meeting = 2 AND (pg_temp.row((SELECT past FROM ev))).participated = 1);
SELECT pg_temp.ok('a no-show is registered and never in the meeting', (pg_temp.row((SELECT past FROM ev))).no_show = 1);
SELECT pg_temp.ok('no no-shows before the event ends', (pg_temp.row((SELECT future FROM ev))).no_show IS NULL);
SELECT pg_temp.ok('waiting and dropped are counted apart',
  (pg_temp.row((SELECT past FROM ev))).waitlisted = 1 AND (pg_temp.row((SELECT past FROM ev))).dropped = 1);
SELECT pg_temp.ok('a pack entry earns price / entries', (pg_temp.row((SELECT past FROM ev))).revenue_cents = 1000);
SELECT pg_temp.ok('link visitors: a guest once a day, a member once, a rolled-up day by its count',
  (pg_temp.row((SELECT past FROM ev))).link_visitors = 2 + 1 + 5);
SELECT pg_temp.ok('Monday 01:30 in Sofia is that Monday''s week', (pg_temp.row((SELECT past FROM ev))).week_start = '2026-11-30');

-- Each event's row equals what its own journey_rows says.
SELECT pg_temp.ok('the totals equal the events'' journey_rows',
  (SELECT SUM(registered) FROM s) = (
    SELECT count(*) FROM ev, LATERAL (SELECT * FROM journey_rows(ev.past) UNION ALL SELECT * FROM journey_rows(ev.future)) j
    WHERE j.exit IS NULL OR j.exit NOT IN ('cancelled', 'revoked', 'waitlisted'))
  AND (SELECT SUM(participated) FROM s) = (
    SELECT count(*) FROM ev, LATERAL (SELECT * FROM journey_rows(ev.past) UNION ALL SELECT * FROM journey_rows(ev.future)) j
    WHERE j.stage = 'participated' AND (j.exit IS NULL OR j.exit NOT IN ('cancelled', 'revoked', 'waitlisted'))));

CREATE TEMP TABLE sh AS SELECT * FROM sharer_stats('2026-11-01', now() + interval '30 days');
SELECT pg_temp.ok('the leaderboard ranks by participation',
  (SELECT array_agg(name) FROM sh WHERE name LIKE '% Sharer') = ARRAY['Sam Sharer', 'Kim Sharer']);
SELECT pg_temp.ok('a sharer''s visitors, registered and participated',
  (SELECT row(links, visitors, registered, in_meeting, participated) FROM sh WHERE profile_id = pg_temp.pid('st-sam')) = row(1, 8, 2, 2, 1));

SELECT pg_temp.ok('three unused pack entries are prepaid', prepaid_pack_cents() >= 3000);

SELECT set_config('request.jwt.claims', '{"role":"authenticated"}', true);
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['SELECT * FROM attendance_stats(now(), now())', 'SELECT * FROM sharer_stats(now(), now())', 'SELECT prepaid_pack_cents()'] LOOP
    BEGIN
      EXECUTE f;
      RAISE EXCEPTION 'FAIL: authenticated ran %', f;
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM NOT LIKE '%service_role only%' THEN RAISE; END IF;
    END;
  END LOOP;
  RAISE NOTICE 'ok the stats are service_role only';
END $$;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
