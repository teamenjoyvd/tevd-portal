-- 2611-DEV-906. Admissions hold every registration: in person, role holders,
-- any event source, online without Zoom, the free product, one seat count.
-- Run by scripts/test-ticket-sql.mjs inside BEGIN ... ROLLBACK.
-- Every check raises on failure, so psql ON_ERROR_STOP is the test result.
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);

CREATE FUNCTION pg_temp.ok(p_label text, p_cond boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'FAIL: %', p_label; END IF;
  RAISE NOTICE 'ok %', p_label;
END $$;

-- The SQLSTATE a statement raises, or NULL when it succeeds.
CREATE FUNCTION pg_temp.state(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE;
END $$;

INSERT INTO profiles (clerk_id, first_name, last_name, role, abo_number) VALUES
  ('ad-host', 'Ho', 'St', 'member', '9200001'),
  ('ad-mem', 'Me', 'Mber', 'member', '9200002');
CREATE FUNCTION pg_temp.pid(p text) RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM profiles WHERE clerk_id = p $$;

-- A Google-synced in-person event with two seats, an online event with a
-- plain meeting URL, and a Zoom event.
CREATE FUNCTION pg_temp.event(p_source text, p_url text DEFAULT NULL, p_seats integer DEFAULT NULL)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO calendar_events (title, start_time, end_time, week_number, source, meeting_url, in_person_capacity)
  VALUES ('admissions test', now() + interval '2 days', now() + interval '2 days 1 hour', 1, p_source::calendar_event_source, p_url, p_seats)
  RETURNING id $$;
CREATE TEMP TABLE ev AS SELECT
  pg_temp.event('google', NULL, 2) AS room,
  pg_temp.event('google', 'https://meet.example/abc') AS meet,
  pg_temp.event('zoom') AS zoom;
INSERT INTO ticket_products (kind, event_id, price_cents, entries) SELECT 'free_registration', zoom, 0, 1 FROM ev;

CREATE FUNCTION pg_temp.reg(p_event uuid, p_name text, p_mode text, p_via text DEFAULT 'registration', p_profile uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT register_free_admission(p_event, p_name, lower(p_name) || '@example.com', p_profile, p_mode, p_via, NULL,
    gen_random_uuid()::text, gen_random_uuid()::text) $$;

-- In person, on a Google event with no product yet.
CREATE TEMP TABLE r1 AS SELECT pg_temp.reg((SELECT room FROM ev), 'Ann', 'in_person') AS r;
SELECT pg_temp.ok('in-person registration on a non-ticketed event is created',
  (r->>'created')::boolean AND r->'admission'->>'mode' = 'in_person' AND r->'admission'->>'status' = 'active') FROM r1;
SELECT pg_temp.ok('a registration is not a check-in', r->'admission'->>'checked_in_at' IS NULL) FROM r1;
SELECT pg_temp.ok('the free product was created for the event, once',
  count(*) = 1) FROM ticket_products WHERE event_id = (SELECT room FROM ev) AND kind = 'free_registration' AND active;
SELECT pg_temp.ok('the journey shows it as registered',
  stage = 'registered' AND exit IS NULL) FROM journey_rows((SELECT room FROM ev)) WHERE name = 'Ann';

-- A second in-person place takes the last seat; a third is refused.
SELECT pg_temp.reg((SELECT room FROM ev), 'Cara', 'in_person');
SELECT pg_temp.ok('a third in-person admission is refused: the event is full',
  pg_temp.state(format('SELECT pg_temp.reg(%L, %L, %L)', (SELECT room FROM ev), 'Bob', 'in_person')) = 'TK008');

-- 2612-DEV-948: the old registrations table and what only it used are gone;
-- the reschedule trigger on calendar_events stays (it now covers admissions only).
SELECT pg_temp.ok('guest_registrations is dropped', to_regclass('public.guest_registrations') IS NULL);
SELECT pg_temp.ok('waiting_list and v_member_history are dropped',
  to_regclass('public.waiting_list') IS NULL AND to_regclass('public.v_member_history') IS NULL);
SELECT pg_temp.ok('guest_capacity and click_count are dropped', NOT EXISTS (
  SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
    AND (table_name, column_name) IN (('calendar_events', 'guest_capacity'), ('event_share_links', 'click_count'))));
SELECT pg_temp.ok('the old functions are dropped', NOT EXISTS (
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'
    AND p.proname IN ('get_event_registrations_for_viewer', 'increment_share_link_click', 'admin_delete_event_with_registrations',
                      'fn_schedule_guest_reminders', 'fn_schedule_guest_reminders_record', 'enforce_event_guest_capacity',
                      'guest_registrations_frozen')));
SELECT pg_temp.ok('no function still names the old table or column', NOT EXISTS (
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('public', 'private') AND p.prokind = 'f'
    AND (pg_get_functiondef(p.oid) ILIKE '%guest_registrations%' OR pg_get_functiondef(p.oid) ILIKE '%guest_capacity%')));
SELECT pg_temp.ok('the reminder reschedule trigger is still on calendar_events', EXISTS (
  SELECT 1 FROM pg_trigger WHERE tgname = 'trg_reschedule_guest_reminders' AND tgrelid = 'public.calendar_events'::regclass));

-- 2612-DEV-950: the registration_id columns are gone, and enqueue_notification
-- still upserts one pending row per profile, type and channel on the rebuilt index.
SELECT pg_temp.ok('the registration_id columns are dropped', NOT EXISTS (
  SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
    AND table_name IN ('notification_queue', 'notification_delivery_log') AND column_name = 'registration_id'));
SELECT enqueue_notification(pg_temp.pid('ad-host'), 'doc_expiry', 'email', '{"n": 1}', now() + interval '1 day');
SELECT enqueue_notification(pg_temp.pid('ad-host'), 'doc_expiry', 'email', '{"n": 2}', now() + interval '2 days');
SELECT pg_temp.ok('enqueue_notification upserts: one row, the latest payload', (
  SELECT count(*) = 1 AND bool_and(payload->>'n' = '2') FROM notification_queue
  WHERE profile_id = pg_temp.pid('ad-host') AND type = 'doc_expiry' AND channel = 'email'));

-- Role holders take no seat, even on a full event.
CREATE TEMP TABLE r2 AS SELECT pg_temp.reg((SELECT room FROM ev), 'Host', 'in_person', 'role', pg_temp.pid('ad-host')) AS r;
SELECT pg_temp.ok('a role holder is admitted on a full event', (r->>'created')::boolean AND r->'admission'->>'admitted_via' = 'role') FROM r2;
SELECT pg_temp.ok('the role holder takes no seat', in_person_seats_taken((SELECT room FROM ev), NULL) = 2);

-- Registering twice returns the place already held.
SELECT pg_temp.ok('the same profile registering again gets its place back',
  NOT (pg_temp.reg((SELECT room FROM ev), 'Host again', 'in_person', 'role', pg_temp.pid('ad-host'))->>'created')::boolean);

-- Online with no Zoom: active at once, with the meeting URL.
CREATE TEMP TABLE r3 AS SELECT pg_temp.reg((SELECT meet FROM ev), 'Cid', 'online') AS r;
SELECT pg_temp.ok('online without Zoom is active with the meeting URL',
  r->'admission'->>'status' = 'active' AND r->'admission'->>'zoom_join_link' = 'https://meet.example/abc') FROM r3;

-- A Zoom event still waits for Zoom.
SELECT pg_temp.ok('online on a Zoom event waits for Zoom',
  pg_temp.reg((SELECT zoom FROM ev), 'Dee', 'online')->'admission'->>'status' = 'pending_zoom');

-- A deactivated product means registration is closed: no new one is made.
UPDATE ticket_products SET active = false WHERE event_id = (SELECT meet FROM ev);
SELECT pg_temp.ok('a deactivated free product closes registration',
  pg_temp.state(format('SELECT pg_temp.reg(%L, %L, %L)', (SELECT meet FROM ev), 'Eve', 'online')) = 'TK004');
SELECT pg_temp.ok('and no second product appears', count(*) = 1) FROM ticket_products WHERE event_id = (SELECT meet FROM ev);
INSERT INTO ticket_products (kind, event_id, price_cents, entries)
  SELECT 'single', pg_temp.event('portal'), 1500, 1;
SELECT pg_temp.ok('a paid event never gets a free product',
  pg_temp.state(format('SELECT pg_temp.reg(%L, %L, %L)',
    (SELECT event_id FROM ticket_products WHERE kind = 'single' AND price_cents = 1500 ORDER BY created_at DESC LIMIT 1), 'Pay', 'online')) = 'TK004');

-- The door stays ticketed-only, and a walk-in is still a check-in.
SELECT pg_temp.ok('a walk-in on a non-ticketed event is refused',
  pg_temp.state(format('SELECT pg_temp.reg(%L, %L, %L, %L)', (SELECT room FROM ev), 'Walk', 'in_person', 'walk_in')) = 'TK002');
SELECT pg_temp.ok('a walk-in cannot be online',
  pg_temp.state(format('SELECT pg_temp.reg(%L, %L, %L, %L)', (SELECT zoom FROM ev), 'Walk', 'online', 'walk_in')) = 'TK010');

-- Cancellation is recorded and the journey shows it.
UPDATE ticket_admissions SET status = 'revoked', cancelled_at = now()
  WHERE id = ((SELECT r FROM r1)->'admission'->>'id')::uuid;
SELECT pg_temp.ok('a cancelled place shows as cancelled with its time',
  exit = 'cancelled' AND cancelled_at IS NOT NULL) FROM journey_rows((SELECT room FROM ev)) WHERE name = 'Ann';
SELECT pg_temp.ok('and frees its seat', in_person_seats_taken((SELECT room FROM ev), NULL) = 1);
SELECT pg_temp.ok('admitted_via accepts role and still refuses nonsense',
  pg_temp.state($q$UPDATE ticket_admissions SET admitted_via = 'teleport' WHERE admitted_via = 'role'$q$) = '23514');

-- 2611-DEV-907: reminders for admissions. The events above start in 2 days.
SELECT pg_temp.ok('a booked place gets both reminders, addressed to the attendee',
  count(*) = 2 AND bool_and(payload->>'email' = 'cid@example.com'))
  FROM notification_queue WHERE admission_id = ((SELECT r FROM r3)->'admission'->>'id')::uuid;
SELECT pg_temp.ok('a role holder gets them too',
  count(*) = 2) FROM notification_queue WHERE admission_id = ((SELECT r FROM r2)->'admission'->>'id')::uuid;
SELECT pg_temp.ok('a cancelled place has none left',
  count(*) = 0) FROM notification_queue WHERE admission_id = ((SELECT r FROM r1)->'admission'->>'id')::uuid;

-- A door admission gets none; one booked 30 minutes before the start gets only the 15-minute one.
CREATE TEMP TABLE soon AS SELECT pg_temp.event('portal') AS id;
UPDATE calendar_events SET start_time = now() + interval '30 minutes', end_time = now() + interval '90 minutes'
  WHERE id = (SELECT id FROM soon);
CREATE TEMP TABLE r4 AS SELECT pg_temp.reg((SELECT id FROM soon), 'Fay', 'in_person') AS r;
SELECT pg_temp.ok('booked 30 minutes before: only the 15-minute reminder',
  array_agg(type::text) = ARRAY['event_reminder_15m'])
  FROM notification_queue WHERE admission_id = ((SELECT r FROM r4)->'admission'->>'id')::uuid;
INSERT INTO ticket_products (kind, event_id, price_cents, entries) SELECT 'single', id, 1000, 1 FROM soon;
INSERT INTO ticket_passes (product_id, holder_name, holder_email, entries_total, expires_at, unlock_code, qr_token)
  SELECT p.id, 'Door', 'door@example.com', 1, now() + interval '1 day', 'ad-door', 'ad-door'
  FROM ticket_products p WHERE p.event_id = (SELECT id FROM soon) AND p.kind = 'single';
SELECT ticket_admit((SELECT id FROM ticket_passes WHERE unlock_code = 'ad-door'), (SELECT id FROM soon),
  '[{"name":"Door"}]', 'in_person', 'qr', NULL, now());
SELECT pg_temp.ok('a door admission gets no reminder',
  NOT EXISTS (SELECT 1 FROM notification_queue q JOIN ticket_admissions a ON a.id = q.admission_id
              WHERE a.attendee_name = 'Door'));

-- 2612-DEV-1064: reminders are claimed by the portal job only, once, and again
-- when the run that held them died.
CREATE FUNCTION pg_temp.due(p_patch text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE 'UPDATE notification_queue SET ' || p_patch || ' WHERE admission_id = $1'
    USING ((SELECT r FROM r4)->'admission'->>'id')::uuid;
END $$;
CREATE FUNCTION pg_temp.claims() RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM claim_due_reminders('test', 1000) q WHERE q.admission_id = ((SELECT r FROM r4)->'admission'->>'id')::uuid $$;
SELECT pg_temp.ok('a reminder not due yet is not claimed', pg_temp.claims() = 0);
SELECT pg_temp.due($q$send_at = now() - interval '1 minute'$q$);
SELECT pg_temp.ok('the edge function never gets a reminder',
  NOT EXISTS (SELECT 1 FROM claim_due_notifications('email', 'test', 1000) WHERE type::text LIKE 'event_reminder%'));
SELECT pg_temp.ok('the portal job claims a due reminder', pg_temp.claims() = 1);
SELECT pg_temp.ok('once', pg_temp.claims() = 0);
SELECT pg_temp.due($q$claimed_at = now() - interval '6 minutes'$q$);
SELECT pg_temp.ok('again when the run that held it died', pg_temp.claims() = 1);
SELECT pg_temp.due($q$claimed_at = now() - interval '6 minutes', attempts = max_attempts$q$);
SELECT pg_temp.ok('but never past the last attempt', pg_temp.claims() = 0);
SELECT pg_temp.due($q$status = 'sent'$q$);
SELECT pg_temp.ok('and never one that was sent', pg_temp.claims() = 0);
SELECT set_config('request.jwt.claims', '{}', true);
SELECT pg_temp.ok('a claim-less call is refused', pg_temp.state($q$SELECT * FROM claim_due_reminders('x')$q$) = 'P0001');
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);

-- Moving the event moves the reminders; turning reminders off and on brings them back.
UPDATE calendar_events SET start_time = start_time + interval '1 day', end_time = end_time + interval '1 day'
  WHERE id = (SELECT meet FROM ev);
SELECT pg_temp.ok('moving the event moves the admission reminders',
  bool_and(q.send_at > now() + interval '2 days 23 hours' - interval '1 hour'))
  FROM notification_queue q WHERE admission_id = ((SELECT r FROM r3)->'admission'->>'id')::uuid;
UPDATE calendar_events SET reminders_enabled = false WHERE id = (SELECT meet FROM ev);
SELECT pg_temp.ok('turning reminders off clears them',
  NOT EXISTS (SELECT 1 FROM notification_queue WHERE admission_id = ((SELECT r FROM r3)->'admission'->>'id')::uuid));
UPDATE calendar_events SET reminders_enabled = true WHERE id = (SELECT meet FROM ev);
SELECT pg_temp.ok('turning them back on re-queues the admission',
  count(*) = 2) FROM notification_queue WHERE admission_id = ((SELECT r FROM r3)->'admission'->>'id')::uuid;

-- 2612-DEV-970: cancelling a Google event that took registrations revokes its
-- places instead of refusing it as "not a ticketed event".
CREATE TEMP TABLE g AS SELECT pg_temp.event('google', 'https://meet.example/cxl') AS ev;
SELECT pg_temp.reg((SELECT ev FROM g), 'Gina', 'online');
SELECT pg_temp.ok('cancelling a Google event revokes its admissions',
  count(*) = 1 AND bool_and(status = 'revoked')) FROM g, LATERAL cancel_ticketed_session(g.ev, NULL);
SELECT pg_temp.ok('and marks its tickets cancelled',
  tickets_cancelled_at IS NOT NULL) FROM calendar_events WHERE id = (SELECT ev FROM g);

-- 2612-DEV-1030 (ADR-024): a Monday Business Preview place gets one reminder, the hour before.
CREATE TEMP TABLE mon AS SELECT pg_temp.event('zoom') AS id;
UPDATE calendar_events SET series_key = 'monday' WHERE id = (SELECT id FROM mon);
INSERT INTO ticket_products (kind, event_id, price_cents, entries) SELECT 'free_registration', id, 0, 1 FROM mon;
CREATE TEMP TABLE r5 AS SELECT pg_temp.reg((SELECT id FROM mon), 'Mona', 'online') AS r;
SELECT pg_temp.ok('a Monday place gets only the 1-hour reminder',
  array_agg(type::text) = ARRAY['event_reminder_1h'])
  FROM notification_queue WHERE admission_id = ((SELECT r FROM r5)->'admission'->>'id')::uuid;
UPDATE ticket_admissions SET status = 'revoked', cancelled_at = now()
  WHERE id = ((SELECT r FROM r5)->'admission'->>'id')::uuid;
SELECT pg_temp.ok('and none once the place is cancelled',
  count(*) = 0) FROM notification_queue WHERE admission_id = ((SELECT r FROM r5)->'admission'->>'id')::uuid;
