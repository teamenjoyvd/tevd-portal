-- 2612-DEV-926: requests for a place, letting people in, role approval as an
-- admission. Run by scripts/test-ticket-sql.mjs inside BEGIN ... ROLLBACK.
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);

CREATE FUNCTION pg_temp.ok(p_label text, p_cond boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'FAIL: %', p_label; END IF;
  RAISE NOTICE 'ok %', p_label;
END $$;
CREATE FUNCTION pg_temp.state(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE;
END $$;

INSERT INTO profiles (clerk_id, first_name, last_name, role, abo_number, contact_email) VALUES
  ('wr-host', 'Ho', 'St', 'member', '9260001', 'host@example.com');
CREATE FUNCTION pg_temp.pid(p text) RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM profiles WHERE clerk_id = p $$;

-- One seat in a room, and an online event with a plain meeting URL.
CREATE TEMP TABLE ev AS
  WITH r AS (INSERT INTO calendar_events (title, start_time, end_time, week_number, source, location, in_person_capacity)
             VALUES ('writers room', now() + interval '2 days', now() + interval '2 days 1 hour', 1, 'portal', 'Sofia', 1) RETURNING id),
       m AS (INSERT INTO calendar_events (title, start_time, end_time, week_number, source, meeting_url, online_capacity)
             VALUES ('writers meet', now() + interval '2 days', now() + interval '2 days 1 hour', 1, 'portal', 'https://meet.example/x', 1) RETURNING id)
  SELECT (SELECT id FROM r) AS room, (SELECT id FROM m) AS meet;

CREATE FUNCTION pg_temp.reg(p_event uuid, p_name text, p_mode text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT register_free_admission(p_event, p_name, lower(p_name) || '@example.com', NULL, p_mode, 'registration', NULL,
    gen_random_uuid()::text, gen_random_uuid()::text) $$;
CREATE FUNCTION pg_temp.ask(p_event uuid, p_name text, p_mode text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT request_free_place(p_event, p_name, lower(p_name) || '@example.com', NULL, p_mode,
    gen_random_uuid()::text, gen_random_uuid()::text) $$;

SELECT pg_temp.reg(room, 'Ann', 'in_person') FROM ev;
SELECT pg_temp.ok('the room is full', pg_temp.state(format('SELECT pg_temp.reg(%L, %L, %L)', (SELECT room FROM ev), 'Bob', 'in_person')) = 'TK008');

CREATE TEMP TABLE w AS SELECT pg_temp.ask(room, 'Bob', 'in_person') AS r FROM ev;
SELECT pg_temp.ok('a full event takes a request', (r->>'created')::boolean AND r->'admission'->>'status' = 'waitlisted') FROM w;
SELECT pg_temp.ok('a request takes no seat', in_person_seats_taken((SELECT room FROM ev), NULL) = 1);
SELECT pg_temp.ok('asking again returns the same request',
  NOT (pg_temp.ask(room, 'Bob', 'in_person')->>'created')::boolean
  AND (SELECT count(*) FROM ticket_admissions WHERE event_id = (SELECT room FROM ev) AND status = 'waitlisted') = 1) FROM ev;
SELECT pg_temp.ok('someone with a place gets that place back, not a request',
  (pg_temp.ask(room, 'Ann', 'in_person')->'admission'->>'status') = 'active') FROM ev;
SELECT pg_temp.ok('the journey says waiting for a place',
  exit = 'waitlisted') FROM journey_rows((SELECT room FROM ev)) WHERE name = 'Bob';

CREATE TEMP TABLE let AS SELECT admit_waitlisted((r->'admission'->>'id')::uuid, NULL) AS a FROM w;
SELECT pg_temp.ok('letting in admits past capacity, in person active', (a).status = 'active' AND (a).admitted_via = 'admin') FROM let;
SELECT pg_temp.ok('now two seats are taken', in_person_seats_taken((SELECT room FROM ev), NULL) = 2);
SELECT pg_temp.ok('letting in twice does nothing', admit_waitlisted((r->'admission'->>'id')::uuid, NULL) IS NULL) FROM w;

-- Online without Zoom: let in means active with the meeting URL.
SELECT pg_temp.reg(meet, 'Cat', 'online') FROM ev;
CREATE TEMP TABLE w2 AS SELECT pg_temp.ask(meet, 'Dan', 'online') AS r FROM ev;
SELECT pg_temp.ok('online waitlist, then let in with the meeting link',
  (admit_waitlisted((r->'admission'->>'id')::uuid, NULL)).zoom_join_link = 'https://meet.example/x') FROM w2;

-- Full before anyone registered: the refusal rolls back the free product the
-- registration made, so the request must make it.
CREATE TEMP TABLE ev0 AS
  WITH z AS (INSERT INTO calendar_events (title, start_time, end_time, week_number, source, meeting_url, online_capacity)
             VALUES ('writers zero', now() + interval '2 days', now() + interval '2 days 1 hour', 1, 'portal', 'https://meet.example/z', 0) RETURNING id)
  SELECT id FROM z;
SELECT pg_temp.ok('a full event with no product refuses the registration',
  pg_temp.state(format('SELECT pg_temp.reg(%L, %L, %L)', (SELECT id FROM ev0), 'Fay', 'online')) IS NOT NULL);
SELECT pg_temp.ok('and still takes a request',
  (pg_temp.ask(id, 'Fay', 'online')->'admission'->>'status') = 'waitlisted') FROM ev0;
SELECT pg_temp.ok('which made the event its free product',
  (SELECT count(*) FROM ticket_products WHERE event_id = (SELECT id FROM ev0) AND kind = 'free_registration') = 1);
INSERT INTO ticket_products (kind, price_cents, entries, event_id, active)
  SELECT 'single', 500, 1, id, true FROM ev0;
UPDATE ticket_products SET active = false WHERE event_id = (SELECT id FROM ev0) AND kind = 'free_registration';
SELECT pg_temp.ok('an event set up with products gets no free one made',
  pg_temp.state(format('SELECT pg_temp.ask(%L, %L, %L)', (SELECT id FROM ev0), 'Gus', 'online')) = 'TK004');

-- A cancelled event takes no requests.
UPDATE calendar_events SET cancelled_at = now(), cancelled_source = 'admin', cancel_finalise_at = now() WHERE id = (SELECT room FROM ev);
SELECT pg_temp.ok('a cancelled event refuses a request',
  pg_temp.state(format('SELECT pg_temp.ask(%L, %L, %L)', (SELECT room FROM ev), 'Eve', 'in_person')) = 'TK003');
UPDATE calendar_events SET cancelled_at = NULL, cancelled_source = NULL, cancel_finalise_at = NULL WHERE id = (SELECT room FROM ev);

-- Role approval: an admission, no guest row, no seat.
INSERT INTO event_role_requests (event_id, profile_id, role_label, status)
  SELECT room, pg_temp.pid('wr-host'), 'HOST', 'pending' FROM ev;
SELECT approve_event_role_request(id) FROM event_role_requests WHERE profile_id = pg_temp.pid('wr-host');
SELECT pg_temp.ok('the approved holder has a role admission in person',
  EXISTS (SELECT 1 FROM ticket_admissions a JOIN ticket_passes p ON p.id = a.pass_id
          WHERE a.event_id = (SELECT room FROM ev) AND p.holder_profile_id = pg_temp.pid('wr-host')
            AND a.admitted_via = 'role' AND a.mode = 'in_person' AND a.status = 'active'));
SELECT pg_temp.ok('and it is the holder''s only place', (
  SELECT count(*) FROM ticket_admissions a JOIN ticket_passes p ON p.id = a.pass_id
  WHERE a.event_id = (SELECT room FROM ev) AND p.holder_profile_id = pg_temp.pid('wr-host')) = 1);
SELECT pg_temp.ok('the holder takes no seat', in_person_seats_taken((SELECT room FROM ev), NULL) = 2);
SELECT pg_temp.ok('the pass code is in the door format',
  p.unlock_code ~ '^[2-9A-HJ-NP-Z]{8}$' AND length(p.qr_token) = 43)
  FROM ticket_passes p WHERE p.holder_profile_id = pg_temp.pid('wr-host');
SELECT approve_event_role_request(id) FROM event_role_requests WHERE profile_id = pg_temp.pid('wr-host');
SELECT pg_temp.ok('approving again keeps one admission',
  (SELECT count(*) FROM ticket_admissions a JOIN ticket_passes p ON p.id = a.pass_id
   WHERE a.event_id = (SELECT room FROM ev) AND p.holder_profile_id = pg_temp.pid('wr-host')) = 1);

-- Guards.
SELECT set_config('request.jwt.claims', '{"role":"authenticated"}', true);
SELECT pg_temp.ok('request_free_place refuses a non-service role',
  pg_temp.state(format('SELECT pg_temp.ask(%L, %L, %L)', (SELECT room FROM ev), 'Zed', 'in_person')) IS NOT NULL);
SELECT pg_temp.ok('admit_waitlisted refuses a non-service role',
  pg_temp.state(format('SELECT admit_waitlisted(%L, NULL)', gen_random_uuid())) IS NOT NULL);
