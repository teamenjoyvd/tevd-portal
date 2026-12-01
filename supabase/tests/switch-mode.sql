-- 2612-DEV-958: an attendee switches their own place between online and in person.
-- Run by scripts/test-ticket-sql.mjs inside BEGIN ... ROLLBACK.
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

-- Both modes, one seat each: a plain meeting URL and a room.
CREATE TEMP TABLE ev AS
  WITH b AS (INSERT INTO calendar_events (title, start_time, end_time, week_number, source, meeting_url, location, online_capacity, in_person_capacity)
             VALUES ('switch both', now() + interval '2 days', now() + interval '2 days 1 hour', 1, 'portal', 'https://meet.example/s', 'Sofia', 1, 1) RETURNING id),
       o AS (INSERT INTO calendar_events (title, start_time, end_time, week_number, source, meeting_url)
             VALUES ('switch online only', now() + interval '2 days', now() + interval '2 days 1 hour', 1, 'portal', 'https://meet.example/o') RETURNING id)
  SELECT (SELECT id FROM b) AS both_ev, (SELECT id FROM o) AS online_ev;

CREATE FUNCTION pg_temp.reg(p_event uuid, p_name text, p_email text, p_mode text) RETURNS uuid LANGUAGE sql AS $$
  SELECT (register_free_admission(p_event, p_name, p_email, NULL, p_mode, 'registration', NULL,
    gen_random_uuid()::text, gen_random_uuid()::text)->'admission'->>'id')::uuid $$;
CREATE FUNCTION pg_temp.sw(p_id uuid, p_mode text) RETURNS ticket_admissions LANGUAGE sql AS $$
  SELECT switch_admission_mode(p_id, p_mode, NULL, NULL, NULL, false) $$;
CREATE FUNCTION pg_temp.code(p_id uuid, p_mode text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.state(format('SELECT pg_temp.sw(%L, %L)', p_id, p_mode)) $$;

CREATE TEMP TABLE p AS SELECT
  pg_temp.reg(both_ev, 'Ann', 'ann@example.com', 'online') AS ann,
  pg_temp.reg(online_ev, 'Oli', 'oli@example.com', 'online') AS oli
FROM ev;

UPDATE ticket_admissions SET share_link_id = NULL, join_clicked_at = now() - interval '1 hour' WHERE id = (SELECT ann FROM p);

SELECT pg_temp.ok('a check changes nothing',
  switch_admission_mode(ann, 'in_person', NULL, NULL, NULL, true) IS NULL
  AND (SELECT mode FROM ticket_admissions WHERE id = ann) = 'online') FROM p;

CREATE TEMP TABLE s1 AS SELECT pg_temp.sw(ann, 'in_person') AS a FROM p;
SELECT pg_temp.ok('online to in person: same row, active, the link is gone',
  (a).id = (SELECT ann FROM p) AND (a).mode = 'in_person' AND (a).status = 'active' AND (a).zoom_join_link IS NULL) FROM s1;
SELECT pg_temp.ok('the stage timestamps stay', (a).join_clicked_at IS NOT NULL) FROM s1;
SELECT pg_temp.ok('it takes the room seat', in_person_seats_taken((SELECT both_ev FROM ev), NULL) = 1);
SELECT pg_temp.ok('switching to the mode it has is refused', pg_temp.code(ann, 'in_person') = 'TK010') FROM p;

-- Bob takes the online seat Ann left, then cannot get the full room.
CREATE TEMP TABLE b AS SELECT pg_temp.reg(both_ev, 'Bob', 'bob@example.com', 'online') AS bob FROM ev;
SELECT pg_temp.ok('a full room refuses the switch', pg_temp.code(bob, 'in_person') = 'TK008') FROM b;
SELECT pg_temp.ok('a full online side refuses the switch back', pg_temp.code(ann, 'online') = 'TK008') FROM p;

UPDATE ticket_admissions SET status = 'revoked' WHERE id = (SELECT bob FROM b);
CREATE TEMP TABLE s2 AS SELECT pg_temp.sw(ann, 'online') AS a FROM p;
SELECT pg_temp.ok('in person to online without Zoom gets the meeting link',
  (a).mode = 'online' AND (a).status = 'active' AND (a).zoom_join_link = 'https://meet.example/s') FROM s2;
SELECT pg_temp.ok('the room seat is free again', in_person_seats_taken((SELECT both_ev FROM ev), NULL) = 0);

SELECT pg_temp.ok('an event with no room refuses in person', pg_temp.code(oli, 'in_person') = 'TK010') FROM p;

-- The same address cannot hold two online places.
CREATE TEMP TABLE d AS SELECT pg_temp.reg(both_ev, 'Ann Two', 'ann2@example.com', 'in_person') AS dup FROM ev;
SELECT pg_temp.ok('an address already online is refused',
  pg_temp.state(format('SELECT switch_admission_mode(%L, %L, %L, NULL, NULL, false)', dup, 'online', 'ANN@example.com')) = 'TK009') FROM d;

-- A Zoom event needs the registration before the switch is written.
UPDATE calendar_events SET zoom_event_ref = 'z-958' WHERE id = (SELECT both_ev FROM ev);
UPDATE ticket_admissions SET status = 'revoked' WHERE id = (SELECT ann FROM p);
SELECT pg_temp.ok('a Zoom event without the registration is refused', pg_temp.code(dup, 'online') = 'TK010') FROM d;
CREATE TEMP TABLE s3 AS SELECT switch_admission_mode(dup, 'online', NULL, 'ref-1', 'https://zoom.example/j', false) AS a FROM d;
SELECT pg_temp.ok('with the registration it stores the ref and the link',
  (a).zoom_ref = 'ref-1' AND (a).zoom_join_link = 'https://zoom.example/j' AND (a).attendee_email = 'ann2@example.com') FROM s3;
SELECT pg_temp.ok('to in person keeps zoom_ref for the caller to cancel',
  (pg_temp.sw(dup, 'in_person')).zoom_ref = 'ref-1') FROM d;

-- After the start, nothing moves.
UPDATE calendar_events SET start_time = now() - interval '1 minute' WHERE id = (SELECT both_ev FROM ev);
SELECT pg_temp.ok('a started event refuses', pg_temp.code(dup, 'online') = 'TK006') FROM d;

SELECT pg_temp.ok('a revoked place cannot switch', pg_temp.code(ann, 'in_person') = 'TK010') FROM p;

SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SELECT pg_temp.ok('only the service role may switch', pg_temp.code(oli, 'online') = 'P0001') FROM p;
