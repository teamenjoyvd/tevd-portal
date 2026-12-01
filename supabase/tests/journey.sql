-- 2611-DEV-896. event_journey: stages, exits, tiering, email masking.
-- Run by scripts/test-ticket-sql.mjs inside BEGIN ... ROLLBACK.
-- Every check raises on failure, so psql ON_ERROR_STOP is the test result.
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);

CREATE FUNCTION pg_temp.ok(p_label text, p_cond boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'FAIL: %', p_label; END IF;
  RAISE NOTICE 'ok %', p_label;
END $$;

-- People: an admin, a core with a downline member, and an outsider member.
INSERT INTO profiles (clerk_id, first_name, last_name, role, abo_number) VALUES
  ('jt-admin', 'Ad', 'Min', 'admin', '9100001'),
  ('jt-core', 'Co', 'Re', 'core', '9100002'),
  ('jt-down', 'Down', 'Line', 'member', '9100003'),
  ('jt-out', 'Out', 'Sider', 'member', '9100004'),
  ('jt-guest', 'Gu', 'Est', 'guest', NULL);
CREATE TEMP TABLE pp AS SELECT clerk_id, id FROM profiles WHERE clerk_id LIKE 'jt-%';
CREATE FUNCTION pg_temp.pid(p text) RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM pp WHERE clerk_id = p $$;
INSERT INTO tree_nodes (profile_id, path, depth) VALUES
  (pg_temp.pid('jt-core'), 'jtcore', 0),
  (pg_temp.pid('jt-down'), 'jtcore.jtdown', 1),
  (pg_temp.pid('jt-out'), 'jtout', 0);

-- A 60-minute event (threshold 15) and a 20-minute one (threshold 10).
CREATE FUNCTION pg_temp.event(p_len interval) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO calendar_events (title, start_time, end_time, week_number, source)
  VALUES ('journey test', now() - interval '2 hours', now() - interval '2 hours' + p_len, 1, 'portal') RETURNING id $$;
CREATE TEMP TABLE ev AS SELECT pg_temp.event('60 minutes') AS long_ev, pg_temp.event('20 minutes') AS short_ev;

INSERT INTO ticket_products (kind, event_id, price_cents, entries)
  SELECT 'free_registration', long_ev, 0, 1 FROM ev;
INSERT INTO ticket_products (kind, event_id, price_cents, entries)
  SELECT 'free_registration', short_ev, 0, 1 FROM ev;

-- Share links: the downline member's and the outsider's.
INSERT INTO event_share_links (event_id, profile_id, token, share_method)
  SELECT long_ev, pg_temp.pid('jt-down'), 'jt-down-link', 'clipboard' FROM ev;
INSERT INTO event_share_links (event_id, profile_id, token, share_method, revoked_at)
  SELECT long_ev, pg_temp.pid('jt-out'), 'jt-out-link', 'clipboard', now() FROM ev;
CREATE FUNCTION pg_temp.link(p text) RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM event_share_links WHERE token = p $$;

-- One admission: a pass plus its admission row, with the signals set directly.
CREATE FUNCTION pg_temp.adm(p_event uuid, p_name text, p_mode text DEFAULT 'online', p_status text DEFAULT 'active',
  p_holder uuid DEFAULT NULL, p_link uuid DEFAULT NULL, p_pass_status text DEFAULT 'active') RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_pass uuid; v_adm uuid;
BEGIN
  INSERT INTO ticket_passes (product_id, holder_name, holder_email, holder_profile_id, entries_total, expires_at, unlock_code, qr_token, status)
  VALUES ((SELECT id FROM ticket_products WHERE event_id = p_event), p_name, lower(p_name) || '@example.com', p_holder, 1,
          now() + interval '30 days', gen_random_uuid()::text, gen_random_uuid()::text, p_pass_status)
  RETURNING id INTO v_pass;
  INSERT INTO ticket_admissions (pass_id, event_id, attendee_name, attendee_email, mode, status, admitted_via, share_link_id)
  VALUES (v_pass, p_event, p_name, lower(p_name) || '@example.com', p_mode, p_status, 'registration', p_link)
  RETURNING id INTO v_adm;
  RETURN v_adm;
END $$;

CREATE FUNCTION pg_temp.mail(p_adm uuid, p_ago interval, p_delivered boolean DEFAULT false, p_bounced boolean DEFAULT false)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO notification_delivery_log (channel, template, recipient, status, admission_id, created_at, delivered_at, bounced_at)
  VALUES ('email', 'ticket_link', 'x@example.com', 'sent', p_adm, now() - p_ago,
          CASE WHEN p_delivered THEN now() END, CASE WHEN p_bounced THEN now() END) $$;

CREATE TEMP TABLE a AS SELECT
  pg_temp.adm(long_ev, 'Fresh') AS fresh,
  pg_temp.adm(long_ev, 'Delivered') AS delivered,
  pg_temp.adm(long_ev, 'Silent') AS silent,
  pg_temp.adm(long_ev, 'Bounced') AS bounced,
  pg_temp.adm(long_ev, 'Clicked', p_link => pg_temp.link('jt-down-link')) AS clicked,
  pg_temp.adm(long_ev, 'Joined') AS joined,
  pg_temp.adm(long_ev, 'Stayed') AS stayed,
  pg_temp.adm(long_ev, 'Brief') AS brief,
  pg_temp.adm(long_ev, 'Door', 'in_person') AS door,
  pg_temp.adm(long_ev, 'Revoked', p_status => 'revoked') AS revoked,
  pg_temp.adm(long_ev, 'Voided', p_pass_status => 'void') AS voided,
  pg_temp.adm(long_ev, 'Pending', p_status => 'pending_zoom') AS pending,
  pg_temp.adm(long_ev, 'Failed', p_status => 'pending_zoom') AS failed,
  pg_temp.adm(long_ev, 'Holder', p_holder => pg_temp.pid('jt-down')) AS holder,
  pg_temp.adm(short_ev, 'Short') AS short
FROM ev;

SELECT pg_temp.mail(fresh, '1 minute') FROM a;
SELECT pg_temp.mail(delivered, '1 hour', true) FROM a;
SELECT pg_temp.mail(silent, '1 hour') FROM a;
SELECT pg_temp.mail(bounced, '1 minute', false, true) FROM a;
UPDATE ticket_admissions SET join_clicked_at = now() WHERE id = (SELECT clicked FROM a);
UPDATE ticket_admissions SET join_clicked_at = now(), attended_online_at = now() WHERE id = (SELECT joined FROM a);
UPDATE ticket_admissions SET attended_online_at = now(), participated_minutes = 15 WHERE id = (SELECT stayed FROM a);
UPDATE ticket_admissions SET attended_online_at = now(), participated_minutes = 14 WHERE id = (SELECT brief FROM a);
UPDATE ticket_admissions SET checked_in_at = now() WHERE id = (SELECT door FROM a);
UPDATE ticket_admissions SET zoom_attempts = 1 WHERE id = (SELECT pending FROM a);
UPDATE ticket_admissions SET zoom_attempts = 2 WHERE id = (SELECT failed FROM a);
UPDATE ticket_admissions SET attended_online_at = now(), participated_minutes = 10 WHERE id = (SELECT short FROM a);

-- 2612-DEV-934: what used to be legacy registrations is now admissions: a
-- member's own sign-up, a guest via the downline link who pressed Join, a
-- guest via the outsider's (revoked) link, and an unattributed guest with no
-- email logged. A cancelled one is the Revoked admission above.
CREATE TEMP TABLE b AS SELECT
  pg_temp.adm(long_ev, 'Out Sider', p_holder => pg_temp.pid('jt-out')) AS outsider,
  pg_temp.adm(long_ev, 'Down Guest', p_link => pg_temp.link('jt-down-link')) AS down_guest,
  pg_temp.adm(long_ev, 'Out Guest', p_link => pg_temp.link('jt-out-link')) AS out_guest,
  pg_temp.adm(long_ev, 'Direct') AS direct
FROM ev;
UPDATE ticket_admissions SET join_clicked_at = now() WHERE id = (SELECT down_guest FROM b);

-- A row left in the frozen table from before 2612-DEV-934 (written past the
-- freeze, as only a migration-era row could be) is no longer read.
ALTER TABLE guest_registrations DISABLE TRIGGER trg_00_guest_registrations_frozen;
INSERT INTO guest_registrations (event_id, name, email, token, expires_at, status)
  SELECT long_ev, 'Legacy Left', 'll@example.com', 'jt-t1', now() + interval '1 day', 'confirmed' FROM ev;
ALTER TABLE guest_registrations ENABLE TRIGGER trg_00_guest_registrations_frozen;

CREATE TEMP TABLE j_admin AS SELECT * FROM event_journey((SELECT long_ev FROM ev), pg_temp.pid('jt-admin'));
CREATE FUNCTION pg_temp.row_of(p_name text) RETURNS text LANGUAGE sql AS $$
  SELECT stage || '/' || coalesce(exit, '-') FROM j_admin WHERE name = p_name $$;

-- Stages
SELECT pg_temp.ok('fresh email: registered, no exit yet', pg_temp.row_of('Fresh') = 'registered/-');
SELECT pg_temp.ok('delivered: email_received', pg_temp.row_of('Delivered') = 'email_received/-');
SELECT pg_temp.ok('no delivery after 10 min: no_email', pg_temp.row_of('Silent') = 'registered/no_email');
SELECT pg_temp.ok('bounced: no_email at once', pg_temp.row_of('Bounced') = 'registered/no_email');
SELECT pg_temp.ok('join pressed: clicked', pg_temp.row_of('Clicked') = 'clicked/-');
SELECT pg_temp.ok('in Zoom: in_meeting', pg_temp.row_of('Joined') = 'in_meeting/-');
SELECT pg_temp.ok('15 minutes: participated', pg_temp.row_of('Stayed') = 'participated/-');
SELECT pg_temp.ok('14 minutes: still in_meeting', pg_temp.row_of('Brief') = 'in_meeting/-');
SELECT pg_temp.ok('door check-in: participated', pg_temp.row_of('Door') = 'participated/-');
SELECT pg_temp.ok('short event threshold is half its length',
  (SELECT stage FROM event_journey((SELECT short_ev FROM ev), pg_temp.pid('jt-admin'))) = 'participated');
-- Exits
SELECT pg_temp.ok('revoked admission: cancelled', pg_temp.row_of('Revoked') = 'registered/cancelled');
SELECT pg_temp.ok('void pass: cancelled', pg_temp.row_of('Voided') = 'registered/cancelled');
SELECT pg_temp.ok('waiting for Zoom: zoom_pending', pg_temp.row_of('Pending') = 'registered/zoom_pending');
SELECT pg_temp.ok('Zoom out of tries: zoom_failed', pg_temp.row_of('Failed') = 'registered/zoom_failed');
SELECT pg_temp.ok('a credited guest who pressed Join: clicked', pg_temp.row_of('Down Guest') = 'clicked/-');
SELECT pg_temp.ok('a place via a link revoked later keeps its stage', pg_temp.row_of('Out Guest') = 'registered/-');
SELECT pg_temp.ok('no email logged: no exit', pg_temp.row_of('Direct') = 'registered/-');
SELECT pg_temp.ok('a member''s own sign-up: registered', pg_temp.row_of('Out Sider') = 'registered/-');
-- Sources and credit
SELECT pg_temp.ok('every row is an admission', (SELECT array_agg(DISTINCT source) FROM j_admin) = ARRAY['admission']);
SELECT pg_temp.ok('the frozen table is not read', NOT EXISTS (SELECT 1 FROM j_admin WHERE name = 'Legacy Left'));
SELECT pg_temp.ok('admin sees every row', (SELECT count(*) FROM j_admin) = 18);
SELECT pg_temp.ok('sharer named on credited admission',
  (SELECT sharer_name FROM j_admin WHERE name = 'Clicked') = 'Down Line');
SELECT pg_temp.ok('admin sees member email', (SELECT email FROM j_admin WHERE name = 'Holder') IS NOT NULL);

-- Tiering
SELECT pg_temp.ok('core sees its downline: holder, credited admission, credited guest',
  (SELECT array_agg(name ORDER BY name) FROM event_journey((SELECT long_ev FROM ev), pg_temp.pid('jt-core')))
  = ARRAY['Clicked', 'Down Guest', 'Holder']);
SELECT pg_temp.ok('core does not see a member email',
  (SELECT email FROM event_journey((SELECT long_ev FROM ev), pg_temp.pid('jt-core')) WHERE name = 'Holder') IS NULL);
SELECT pg_temp.ok('core sees its guest''s email',
  (SELECT email FROM event_journey((SELECT long_ev FROM ev), pg_temp.pid('jt-core')) WHERE name = 'Clicked') IS NOT NULL);
SELECT pg_temp.ok('member sees own sign-up and own guests only',
  (SELECT array_agg(name ORDER BY name) FROM event_journey((SELECT long_ev FROM ev), pg_temp.pid('jt-out')))
  = ARRAY['Out Guest', 'Out Sider']);
SELECT pg_temp.ok('guest sees nothing',
  NOT EXISTS (SELECT 1 FROM event_journey((SELECT long_ev FROM ev), pg_temp.pid('jt-guest'))));

-- journey_rows (2611-DEV-903): the unfiltered core, same stages, no masking.
SELECT pg_temp.ok('journey_rows returns every row',
  (SELECT count(*) FROM journey_rows((SELECT long_ev FROM ev))) = 18);
SELECT pg_temp.ok('journey_rows agrees with event_journey on stage and exit',
  NOT EXISTS (SELECT j.id FROM journey_rows((SELECT long_ev FROM ev)) j JOIN j_admin a USING (id)
              WHERE j.stage IS DISTINCT FROM a.stage OR j.exit IS DISTINCT FROM a.exit));
SELECT pg_temp.ok('journey_rows does not mask a member email',
  (SELECT email FROM journey_rows((SELECT long_ev FROM ev)) WHERE name = 'Holder') IS NOT NULL);

-- The freeze: inserts and updates are refused, deletes still work.
CREATE FUNCTION pg_temp.state(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN EXECUTE p_sql; RETURN 'none'; EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE; END $$;
SELECT pg_temp.ok('the frozen table refuses an insert',
  pg_temp.state(format($q$INSERT INTO guest_registrations (event_id, name, email, token, expires_at, status)
    VALUES (%L, 'New', 'new@example.com', 'jt-t2', now() + interval '1 day', 'confirmed')$q$, (SELECT long_ev FROM ev))) = 'GR934');
SELECT pg_temp.ok('the frozen table refuses an update',
  pg_temp.state($q$UPDATE guest_registrations SET status = 'pending' WHERE token = 'jt-t1'$q$) = 'GR934');
SELECT pg_temp.ok('the frozen table still allows a delete',
  pg_temp.state($q$DELETE FROM guest_registrations WHERE token = 'jt-t1'$q$) = 'none');
-- A separate statement: one snapshot would not see the delete.
SELECT pg_temp.ok('and the row is gone', NOT EXISTS (SELECT 1 FROM guest_registrations WHERE token = 'jt-t1'));

-- Guard
SELECT set_config('request.jwt.claims', '{"role":"authenticated"}', true);
DO $$
BEGIN
  PERFORM * FROM event_journey(gen_random_uuid(), gen_random_uuid());
  RAISE EXCEPTION 'FAIL: non-service role was let through';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM LIKE 'FAIL:%' THEN RAISE; END IF;
  RAISE NOTICE 'ok non-service role is refused';
END $$;
DO $$
BEGIN
  PERFORM * FROM journey_rows(gen_random_uuid());
  RAISE EXCEPTION 'FAIL: journey_rows let a non-service role through';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM LIKE 'FAIL:%' THEN RAISE; END IF;
  RAISE NOTICE 'ok journey_rows refuses a non-service role';
END $$;

-- 2612-DEV-923: "no email" only while delivery tracking works.
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
CREATE FUNCTION pg_temp.exit_of(p_name text) RETURNS text LANGUAGE sql AS $$
  SELECT exit FROM journey_rows((SELECT long_ev FROM ev)) WHERE name = p_name $$;
SELECT pg_temp.ok('tracking works while a delivery event arrived in 24 h', email_tracking_ok());
SELECT pg_temp.ok('so a silent email is no_email', pg_temp.exit_of('Silent') = 'no_email');

-- Every event older than a day, and an email sent an hour ago through Resend.
UPDATE notification_delivery_log SET delivered_at = delivered_at - interval '2 days' WHERE delivered_at IS NOT NULL;
UPDATE notification_delivery_log SET bounced_at = bounced_at - interval '2 days' WHERE bounced_at IS NOT NULL;
UPDATE notification_delivery_log SET resend_id = 're_jt_silent' WHERE admission_id = (SELECT silent FROM a);
SELECT pg_temp.ok('no event in 24 h after a send: tracking is down', NOT email_tracking_ok());
SELECT pg_temp.ok('then a silent email is email_unknown', pg_temp.exit_of('Silent') = 'email_unknown');
SELECT pg_temp.ok('a bounce is still no_email', pg_temp.exit_of('Bounced') = 'no_email');
SELECT pg_temp.ok('a fresh send is not judged yet', pg_temp.exit_of('Fresh') IS NULL);
SELECT pg_temp.ok('event_journey carries email_unknown too',
  (SELECT exit FROM event_journey((SELECT long_ev FROM ev), pg_temp.pid('jt-admin')) WHERE name = 'Silent') = 'email_unknown');

UPDATE notification_delivery_log SET created_at = now() - interval '2 days' WHERE resend_id IS NOT NULL;
SELECT pg_temp.ok('nothing sent in 24 h: nothing to judge, tracking counts as working', email_tracking_ok());

-- Where the minutes came from.
UPDATE ticket_admissions SET participation_source = 'report' WHERE id = (SELECT stayed FROM a);
UPDATE ticket_admissions SET participation_source = 'webhook' WHERE id = (SELECT brief FROM a);
SELECT pg_temp.ok('journey rows say where minutes came from',
  (SELECT participation_source FROM journey_rows((SELECT long_ev FROM ev)) WHERE name = 'Stayed') = 'report'
  AND (SELECT participation_source FROM journey_rows((SELECT long_ev FROM ev)) WHERE name = 'Brief') = 'webhook');
SELECT pg_temp.ok('event_journey passes the source through',
  (SELECT participation_source FROM event_journey((SELECT long_ev FROM ev), pg_temp.pid('jt-admin')) WHERE name = 'Brief') = 'webhook');

SELECT set_config('request.jwt.claims', '{"role":"authenticated"}', true);
DO $$
BEGIN
  PERFORM email_tracking_ok();
  RAISE EXCEPTION 'FAIL: email_tracking_ok let a non-service role through';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM LIKE 'FAIL:%' THEN RAISE; END IF;
  RAISE NOTICE 'ok email_tracking_ok refuses a non-service role';
END $$;
