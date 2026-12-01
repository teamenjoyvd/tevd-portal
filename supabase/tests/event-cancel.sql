-- 2611-DEV-823. Run by scripts/test-ticket-sql.mjs inside BEGIN ... ROLLBACK.
-- Every check raises on failure, so psql ON_ERROR_STOP is the test result.
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);

CREATE FUNCTION pg_temp.ok(p_label text, p_cond boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'FAIL: %', p_label; END IF;
  RAISE NOTICE 'ok %', p_label;
END $$;

CREATE FUNCTION pg_temp.ev(p_source text DEFAULT 'google') RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO calendar_events (title, start_time, end_time, week_number, source)
  VALUES ('cancel test', now() + interval '2 days', now() + interval '2 days 2 hours', 1, p_source::calendar_event_source)
  RETURNING id $$;

-- 2612-DEV-934: guest_registrations is frozen. A row left from before the
-- freeze still decides delete vs cancel, so this writes one past the trigger,
-- as only such a row could exist. New sign-ups are free places (pg_temp.place).
CREATE FUNCTION pg_temp.guest(p_event uuid, p_cancelled timestamptz DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  ALTER TABLE guest_registrations DISABLE TRIGGER trg_00_guest_registrations_frozen;
  INSERT INTO guest_registrations (event_id, name, email, token, expires_at, cancelled_at)
  VALUES (p_event, 'Guest', 'guest-' || gen_random_uuid() || '@example.com', gen_random_uuid()::text,
          now() + interval '30 days', p_cancelled);
  ALTER TABLE guest_registrations ENABLE TRIGGER trg_00_guest_registrations_frozen;
END $$;

CREATE FUNCTION pg_temp.place(p_event uuid) RETURNS void LANGUAGE sql AS $$
  SELECT register_free_admission(p_event, 'Guest', 'place-' || gen_random_uuid() || '@example.com', NULL, 'in_person',
    'registration', NULL, gen_random_uuid()::text, gen_random_uuid()::text) $$;

CREATE FUNCTION pg_temp.gone(p_event uuid) RETURNS boolean LANGUAGE sql AS $$
  SELECT NOT EXISTS (SELECT 1 FROM calendar_events WHERE id = p_event) $$;

CREATE FUNCTION pg_temp.cancelled(p_event uuid) RETURNS boolean LANGUAGE sql AS $$
  SELECT cancelled_at IS NOT NULL FROM calendar_events WHERE id = p_event $$;

INSERT INTO profiles (clerk_id, first_name, last_name) VALUES
  ('cancel-test-clerk', 'Role', 'Holder'), ('cancel-test-clerk-2', 'Other', 'Holder');
CREATE TEMP TABLE p AS SELECT id FROM profiles WHERE clerk_id = 'cancel-test-clerk';
CREATE TEMP TABLE p2 AS SELECT id FROM profiles WHERE clerk_id = 'cancel-test-clerk-2';

-- Nothing attached: deleted, along with what cascades.
DO $$
DECLARE e uuid := pg_temp.ev();
BEGIN
  INSERT INTO event_share_links (event_id, profile_id, token, share_method)
    SELECT e, id, 'cancel-test-token', 'clipboard' FROM p;
  PERFORM pg_temp.ok('empty event is deleted', cancel_event(e, 'google') = 'deleted');
  PERFORM pg_temp.ok('empty event row is gone', pg_temp.gone(e));
  PERFORM pg_temp.ok('its share link cascaded', NOT EXISTS (SELECT 1 FROM event_share_links WHERE event_id = e));
END $$;

-- Only leftovers that belong to nobody still attached: deleted.
DO $$
DECLARE e uuid := pg_temp.ev();
BEGIN
  PERFORM pg_temp.guest(e, now());
  INSERT INTO event_role_requests (event_id, profile_id, role_label, status, cancelled_at)
    SELECT e, id, 'HOST', 'cancelled', now() FROM p;
  INSERT INTO event_role_requests (event_id, profile_id, role_label, status)
    SELECT e, id, 'SPEAKER', 'denied' FROM p2;
  PERFORM pg_temp.ok('event with only cancelled sign-ups is deleted', cancel_event(e, 'admin') = 'deleted');
  PERFORM pg_temp.ok('its cancelled registration went with it', NOT EXISTS (SELECT 1 FROM guest_registrations WHERE event_id = e));
END $$;

-- Each kind of attachment makes it a cancel, never a delete.
DO $$
DECLARE e uuid; v text;
BEGIN
  e := pg_temp.ev();
  PERFORM pg_temp.guest(e);
  PERFORM pg_temp.ok('active guest: cancelled', cancel_event(e, 'google') = 'cancelled' AND pg_temp.cancelled(e));

  e := pg_temp.ev();
  PERFORM pg_temp.place(e);
  PERFORM pg_temp.ok('free place: cancelled', cancel_event(e, 'google') = 'cancelled' AND pg_temp.cancelled(e));

  e := pg_temp.ev();
  INSERT INTO event_role_requests (event_id, profile_id, role_label, status) SELECT e, id, 'HOST', 'pending' FROM p;
  PERFORM pg_temp.ok('pending role request: cancelled', cancel_event(e, 'admin') = 'cancelled');

  e := pg_temp.ev();
  INSERT INTO event_role_requests (event_id, profile_id, role_label, status) SELECT e, id, 'SPEAKER', 'approved' FROM p;
  PERFORM pg_temp.ok('approved role request: cancelled', cancel_event(e, 'admin') = 'cancelled');

  e := pg_temp.ev('portal');
  INSERT INTO ticket_products (kind, price_cents, entries, event_id) VALUES ('single', 500, 1, e);
  PERFORM pg_temp.ok('ticket product: cancelled', cancel_event(e, 'tickets') = 'cancelled');
  PERFORM pg_temp.ok('second call is idempotent', cancel_event(e, 'tickets') = 'already_cancelled');
END $$;

-- Grace and source.
DO $$
DECLARE e uuid; r calendar_events;
BEGIN
  e := pg_temp.ev();
  PERFORM pg_temp.guest(e);
  PERFORM cancel_event(e, 'google');
  SELECT * INTO r FROM calendar_events WHERE id = e;
  PERFORM pg_temp.ok('google: 30 minute grace', r.cancel_finalise_at = r.cancelled_at + interval '30 minutes' AND r.cancelled_source = 'google');

  e := pg_temp.ev();
  PERFORM pg_temp.guest(e);
  PERFORM cancel_event(e, 'admin');
  SELECT * INTO r FROM calendar_events WHERE id = e;
  PERFORM pg_temp.ok('admin: no grace', r.cancel_finalise_at = r.cancelled_at AND r.cancelled_source = 'admin');
END $$;

-- Restore, before and after finalisation.
DO $$
DECLARE e uuid; r calendar_events;
BEGIN
  e := pg_temp.ev();
  PERFORM pg_temp.guest(e);
  PERFORM cancel_event(e, 'google');
  PERFORM pg_temp.ok('restore before finalisation', restore_event(e) = 'restored');
  SELECT * INTO r FROM calendar_events WHERE id = e;
  PERFORM pg_temp.ok('restored cleanly', r.cancelled_at IS NULL AND r.cancelled_source IS NULL
    AND r.cancel_finalise_at IS NULL AND r.cancel_finalised_at IS NULL);
  PERFORM pg_temp.ok('restore twice says not cancelled', restore_event(e) = 'not_cancelled');

  PERFORM cancel_event(e, 'admin');
  UPDATE calendar_events SET cancel_finalised_at = now() WHERE id = e;
  PERFORM restore_event(e);
  SELECT * INTO r FROM calendar_events WHERE id = e;
  PERFORM pg_temp.ok('restore after finalisation keeps cancel_finalised_at', r.cancelled_at IS NULL AND r.cancel_finalised_at IS NOT NULL);

  PERFORM pg_temp.ok('unknown event', cancel_event(gen_random_uuid(), 'admin') = 'not_found'
    AND restore_event(gen_random_uuid()) = 'not_found');
END $$;

-- A cancelled event refuses admissions with the cancelled-session code.
DO $$
DECLARE e uuid := pg_temp.ev('portal'); prod uuid; pass uuid; code text := 'none';
BEGIN
  INSERT INTO ticket_products (kind, price_cents, entries, event_id) VALUES ('single', 500, 1, e) RETURNING id INTO prod;
  INSERT INTO ticket_passes (product_id, holder_name, holder_email, entries_total, expires_at, unlock_code, qr_token, status)
    VALUES (prod, 'Holder', 'h@example.com', 1, now() + interval '30 days', gen_random_uuid()::text, gen_random_uuid()::text, 'active')
    RETURNING id INTO pass;
  PERFORM cancel_event(e, 'tickets');
  BEGIN
    PERFORM ticket_admit(pass, e, '[{"name":"Ann"}]', 'in_person', 'admin', NULL, now() + interval '2 days 1 hour');
  EXCEPTION WHEN OTHERS THEN code := SQLSTATE;
  END;
  PERFORM pg_temp.ok('cancelled event refuses ticket_admit with TK003 (got ' || code || ')', code = 'TK003');
END $$;

-- The guard: only the service role.
DO $$
DECLARE e uuid := pg_temp.ev(); msg text := 'none';
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  BEGIN PERFORM cancel_event(e, 'admin'); EXCEPTION WHEN OTHERS THEN msg := SQLERRM; END;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM pg_temp.ok('authenticated caller refused', msg = 'Unauthorized' AND NOT pg_temp.gone(e));

  PERFORM set_config('request.jwt.claims', '', true);
  msg := 'none';
  BEGIN PERFORM restore_event(e); EXCEPTION WHEN OTHERS THEN msg := SQLERRM; END;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM pg_temp.ok('caller without claims refused', msg = 'Unauthorized');
END $$;

-- 2611-DEV-825: role history leaves out cancelled events.
DO $$
DECLARE e uuid := pg_temp.ev('portal'); before_count int; after_count int;
BEGIN
  INSERT INTO event_role_slots (event_id, role_label) VALUES (e, 'HOST') ON CONFLICT DO NOTHING;
  INSERT INTO event_role_requests (event_id, profile_id, role_label, status) SELECT e, id, 'HOST', 'approved' FROM p;
  SELECT total_count INTO before_count FROM member_roles_history WHERE profile_id = (SELECT id FROM p);
  PERFORM cancel_event(e, 'admin');
  SELECT COALESCE((SELECT total_count FROM member_roles_history WHERE profile_id = (SELECT id FROM p)), 0) INTO after_count;
  PERFORM pg_temp.ok('cancelled event leaves member_roles_history counts', after_count = before_count - 1);
END $$;

-- 2611-DEV-827: an active series pass covering a session attaches it.
DO $$
DECLARE e uuid := pg_temp.ev('zoom'); e2 uuid := pg_temp.ev('zoom'); prod uuid;
BEGIN
  UPDATE calendar_events SET series_key = 'cancel-test-series' WHERE id IN (e, e2);
  INSERT INTO ticket_products (kind, price_cents, entries, series_key, validity_days)
    VALUES ('pack', 2000, 4, 'cancel-test-series', 30) RETURNING id INTO prod;
  INSERT INTO ticket_passes (product_id, holder_name, holder_email, entries_total, expires_at, unlock_code, qr_token, status)
    VALUES (prod, 'Series', 's@example.com', 4, now() + interval '30 days', gen_random_uuid()::text, gen_random_uuid()::text, 'active');
  PERFORM pg_temp.ok('series pass counts as attached', (SELECT ticket_rows FROM event_attachments(e)) = 1);
  PERFORM pg_temp.ok('a covered session is cancelled, not deleted', cancel_event(e, 'tickets') = 'cancelled');

  UPDATE ticket_passes SET status = 'void' WHERE product_id = prod;
  PERFORM pg_temp.ok('a void pass does not attach', (SELECT ticket_rows FROM event_attachments(e2)) = 0);
  PERFORM pg_temp.ok('an uncovered session is deleted', cancel_event(e2, 'tickets') = 'deleted');
END $$;

-- 2611-DEV-829: a cancel after a restore that followed finalisation starts over.
DO $$
DECLARE e uuid := pg_temp.ev('portal');
BEGIN
  PERFORM pg_temp.guest(e);
  PERFORM cancel_event(e, 'admin');
  UPDATE calendar_events SET cancel_finalised_at = now() WHERE id = e;
  INSERT INTO event_cancel_notices (event_id, recipient, kind, attempts, sent_at) VALUES (e, 'email:x@example.com', 'guest', 1, now());
  PERFORM restore_event(e);
  PERFORM pg_temp.ok('restore keeps cancel_finalised_at', (SELECT cancel_finalised_at FROM calendar_events WHERE id = e) IS NOT NULL);
  PERFORM pg_temp.ok('re-cancel is a cancellation', cancel_event(e, 'admin') = 'cancelled');
  PERFORM pg_temp.ok('re-cancel clears cancel_finalised_at', (SELECT cancel_finalised_at FROM calendar_events WHERE id = e) IS NULL);
  PERFORM pg_temp.ok('re-cancel clears the old notices', NOT EXISTS (SELECT 1 FROM event_cancel_notices WHERE event_id = e));
END $$;
