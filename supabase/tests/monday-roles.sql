-- 2612-DEV-984: Monday meetings from Google or Zoom get only the Speaker role.
-- Run by scripts/test-ticket-sql.mjs inside BEGIN ... ROLLBACK.

CREATE FUNCTION pg_temp.ok(p_label text, p_cond boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'FAIL: %', p_label; END IF;
  RAISE NOTICE 'ok %', p_label;
END $$;

-- 07.12.2026 is a Monday; 19:00 UTC is 21:00 in Sofia. 13.12.2026 is a Sunday,
-- but 23:30 UTC on it is already Monday 01:30 in Sofia.
INSERT INTO calendar_events (title, start_time, end_time, week_number, source, google_event_id) VALUES
  ('mr-google-monday', '2026-12-07 19:00+00', '2026-12-07 20:00+00', 50, 'google', 'mr-g1'),
  ('mr-google-tuesday', '2026-12-08 19:00+00', '2026-12-08 20:00+00', 50, 'google', 'mr-g2'),
  ('mr-google-sofia-monday', '2026-12-13 23:30+00', '2026-12-14 00:30+00', 51, 'google', 'mr-g3');
INSERT INTO calendar_events (title, start_time, end_time, week_number, source, zoom_event_ref, zoom_session_ref) VALUES
  ('mr-zoom-monday', '2026-12-07 18:00+00', '2026-12-07 19:00+00', 50, 'zoom', '990000000001', 's1');
INSERT INTO calendar_events (title, start_time, end_time, week_number, source, google_event_id, available_roles) VALUES
  ('mr-google-monday-chosen', '2026-12-07 17:00+00', '2026-12-07 18:00+00', 50, 'google', 'mr-g4', '{HOST,SPEAKER}');
INSERT INTO calendar_events (title, start_time, end_time, week_number, source) VALUES
  ('mr-admin-monday', '2026-12-07 16:00+00', '2026-12-07 17:00+00', 50, 'portal');

SELECT pg_temp.ok('a Google Monday gets only Speaker',
  (SELECT available_roles FROM calendar_events WHERE title = 'mr-google-monday') = '{SPEAKER}');
SELECT pg_temp.ok('a Zoom Monday gets only Speaker',
  (SELECT available_roles FROM calendar_events WHERE title = 'mr-zoom-monday') = '{SPEAKER}');
SELECT pg_temp.ok('Monday is decided in Sofia time',
  (SELECT available_roles FROM calendar_events WHERE title = 'mr-google-sofia-monday') = '{SPEAKER}');
SELECT pg_temp.ok('another day keeps every role',
  (SELECT available_roles FROM calendar_events WHERE title = 'mr-google-tuesday') = '{HOST,SPEAKER,PRODUCTS}');
SELECT pg_temp.ok('roles chosen on insert are kept',
  (SELECT available_roles FROM calendar_events WHERE title = 'mr-google-monday-chosen') = '{HOST,SPEAKER}');
SELECT pg_temp.ok('an admin-made Monday keeps its roles',
  (SELECT available_roles FROM calendar_events WHERE title = 'mr-admin-monday') = '{HOST,SPEAKER,PRODUCTS}');
SELECT pg_temp.ok('the Speaker slot exists for a Google Monday',
  (SELECT array_agg(s.role_label) FROM event_role_slots s JOIN calendar_events e ON e.id = s.event_id WHERE e.title = 'mr-google-monday') = '{SPEAKER}');
