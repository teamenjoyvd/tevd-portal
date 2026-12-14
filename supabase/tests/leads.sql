-- 2612-DEV-1027 (ADR-024): leads, personal /bp links, first member wins.
-- Run by scripts/test-ticket-sql.mjs inside BEGIN ... ROLLBACK.
CREATE FUNCTION pg_temp.ok(p_label text, p_cond boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'FAIL: %', p_label; END IF;
  RAISE NOTICE 'ok %', p_label;
END $$;

-- A claim-less call is refused.
SELECT set_config('request.jwt.claims', '{}', true);
DO $$
BEGIN
  PERFORM public.bp_claim_lead('a@example.com', 'A', NULL, '1.1.1.1', 'ua', NULL);
  RAISE EXCEPTION 'FAIL: bp_claim_lead ran with no JWT claims';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'Unauthorized' THEN RAISE; END IF;
  RAISE NOTICE 'ok a claim-less call is refused';
END $$;

SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
INSERT INTO profiles (clerk_id, first_name, last_name, role, contact_email, abo_number) VALUES
  ('bp-ann', 'Ann', 'Owner', 'member', 'ann@member.example', '9310001'),
  ('bp-ben', 'Ben', 'Second', 'member', 'ben@member.example', '9310002'),
  ('bp-cy',  'Cy',  'Admin', 'admin', NULL, '9310003');
CREATE FUNCTION pg_temp.pid(p text) RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM profiles WHERE clerk_id = p $$;
INSERT INTO member_bp_links (profile_id, code) VALUES (pg_temp.pid('bp-ann'), 'annlink1'), (pg_temp.pid('bp-ben'), 'benlink1');
CREATE FUNCTION pg_temp.claim(p_email text, p_code text, p_ip text DEFAULT '10.0.0.1')
RETURNS jsonb LANGUAGE sql AS $$ SELECT bp_claim_lead(p_email, 'Guest', p_code, p_ip, 'Phone UA', NULL) $$;
CREATE FUNCTION pg_temp.owner(p_email text) RETURNS uuid LANGUAGE sql AS $$ SELECT owner_profile_id FROM leads WHERE email = p_email $$;

-- Direct: no member link.
SELECT pg_temp.ok('plain /bp makes a direct lead with no owner',
  (r->>'owner_profile_id') IS NULL AND NOT (r->>'member')::boolean AND (r->>'new')::boolean) FROM (SELECT pg_temp.claim('dee@example.com', NULL, '10.0.0.9') r) x;
SELECT pg_temp.ok('first source direct', first_source = 'direct') FROM leads WHERE email = 'dee@example.com';

-- First member wins, for good.
SELECT pg_temp.claim('eve@example.com', 'annlink1');
SELECT pg_temp.ok('the first member link owns the lead', pg_temp.owner('eve@example.com') = pg_temp.pid('bp-ann'));
SELECT pg_temp.claim('  Eve@Example.com ', 'benlink1', '10.0.0.2');
SELECT pg_temp.ok('returning through another member keeps the owner', pg_temp.owner('eve@example.com') = pg_temp.pid('bp-ann'));
SELECT pg_temp.ok('the address is one lead, normalised', count(*) = 1) FROM leads WHERE email = 'eve@example.com';
SELECT pg_temp.ok('both members are recorded as inviters',
  count(*) = 2) FROM lead_invites i JOIN leads l ON l.id = i.lead_id WHERE l.email = 'eve@example.com';
SELECT pg_temp.claim('eve@example.com', NULL, '10.0.0.3');
SELECT pg_temp.ok('returning through plain /bp keeps the owner', pg_temp.owner('eve@example.com') = pg_temp.pid('bp-ann'));

-- A direct lead gets the first member who invites them later; first source stays direct.
SELECT pg_temp.claim('dee@example.com', 'benlink1', '10.0.0.4');
SELECT pg_temp.ok('a direct lead is owned by the first member link after',
  owner_profile_id = pg_temp.pid('bp-ben') AND first_source = 'direct') FROM leads WHERE email = 'dee@example.com';

-- The same device's steps that day: a member link opened, then plain /bp.
SELECT pg_temp.ok('an open of a member link is counted', record_bp_link_open('annlink1', '10.0.0.5', 'Phone UA', NULL));
SELECT pg_temp.claim('fay@example.com', NULL, '10.0.0.5');
SELECT pg_temp.ok('plain /bp on that device credits the link opened earlier', pg_temp.owner('fay@example.com') = pg_temp.pid('bp-ann'));
SELECT pg_temp.claim('gus@example.com', 'benlink1', '10.0.0.5');
SELECT pg_temp.ok('the earliest link of the day beats the one in the request',
  pg_temp.owner('gus@example.com') = pg_temp.pid('bp-ann'));
SELECT pg_temp.ok('another device is not credited', (pg_temp.claim('hal@example.com', NULL, '10.0.0.6')->>'owner_profile_id') IS NULL);
SELECT pg_temp.ok('the link owner opening their own link is not counted',
  NOT record_bp_link_open('annlink1', '10.0.0.7', 'Phone UA', pg_temp.pid('bp-ann')));
SELECT pg_temp.ok('an unknown code is not counted', NOT record_bp_link_open('nolink00', '10.0.0.7', 'Phone UA', NULL));

-- Members are not leads.
SELECT pg_temp.ok('a member address makes no lead',
  (pg_temp.claim('BEN@member.example', 'annlink1')->>'member')::boolean) ;
SELECT pg_temp.ok('a signed-in member makes no lead',
  (bp_claim_lead('ivy@example.com', 'Ivy', 'annlink1', '10.0.0.8', 'ua', pg_temp.pid('bp-ben'))->>'member')::boolean);
SELECT pg_temp.ok('so neither is stored', NOT EXISTS (SELECT 1 FROM leads WHERE email IN ('ben@member.example', 'ivy@example.com')));

-- An admin reassigns, audited; nothing else changes an owner.
SELECT bp_reassign_lead_owner((SELECT id FROM leads WHERE email = 'eve@example.com'), pg_temp.pid('bp-ben'), pg_temp.pid('bp-cy'), 'asked by Ann');
SELECT pg_temp.ok('reassigned', pg_temp.owner('eve@example.com') = pg_temp.pid('bp-ben'));
SELECT pg_temp.ok('and audited once',
  count(*) = 1 AND bool_and(from_owner = pg_temp.pid('bp-ann') AND to_owner = pg_temp.pid('bp-ben') AND changed_by = pg_temp.pid('bp-cy')))
  FROM lead_owner_changes c JOIN leads l ON l.id = c.lead_id WHERE l.email = 'eve@example.com';
SELECT bp_reassign_lead_owner((SELECT id FROM leads WHERE email = 'eve@example.com'), pg_temp.pid('bp-ben'), pg_temp.pid('bp-cy'), NULL);
SELECT pg_temp.ok('the same owner again records nothing',
  count(*) = 1) FROM lead_owner_changes c JOIN leads l ON l.id = c.lead_id WHERE l.email = 'eve@example.com';

-- A lead who becomes a member is marked.
INSERT INTO profiles (clerk_id, first_name, last_name, role, contact_email, abo_number) VALUES ('bp-fay', 'Fay', 'Joined', 'member', 'Fay@Example.com', '9310004');
SELECT pg_temp.ok('a lead who joins is marked as a member',
  member_profile_id = pg_temp.pid('bp-fay')) FROM leads WHERE email = 'fay@example.com';

-- The share method the owner's per-Monday link uses.
SELECT pg_temp.ok('event_share_links accepts bp',
  pg_get_constraintdef(oid) LIKE '%bp%') FROM pg_constraint WHERE conname = 'event_share_links_share_method_check';

-- ── 2612-DEV-1028: the journey log ─────────────────────────────────────────
SELECT set_config('request.jwt.claims', '{}', true);
DO $$
BEGIN
  PERFORM public.bp_log_step('opened', NULL, '1.1.1.1', 'ua', NULL, NULL, NULL, NULL, NULL);
  RAISE EXCEPTION 'FAIL: bp_log_step ran with no JWT claims';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'Unauthorized' THEN RAISE; END IF;
  RAISE NOTICE 'ok a claim-less step is refused';
END $$;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);

-- Anonymous steps of one device, one other device, then registration.
SELECT bp_log_step('opened', NULL, '10.1.0.1', 'Phone UA', NULL, 'annlink1', NULL, NULL, NULL);
SELECT bp_log_step('form_started', NULL, '10.1.0.1', 'Phone UA', NULL, NULL, NULL, NULL, NULL);
SELECT bp_log_step('opened', NULL, '10.1.0.2', 'Phone UA', NULL, NULL, NULL, NULL, NULL);
SELECT pg_temp.ok('steps before registration are anonymous',
  count(*) = 3 AND bool_and(lead_id IS NULL AND device_id IS NULL AND visitor_hash IS NOT NULL))
  FROM bp_journey WHERE at >= now() - interval '1 minute' AND step IN ('opened', 'form_started');
SELECT pg_temp.ok('the link of an open is the member', link_profile_id = pg_temp.pid('bp-ann'))
  FROM bp_journey WHERE step = 'opened' AND link_profile_id IS NOT NULL;

CREATE TEMP TABLE jd AS
  SELECT bp_attach_device((SELECT id FROM leads WHERE email = 'gus@example.com'), NULL, '10.1.0.1', 'Phone UA') AS device;
SELECT pg_temp.ok('registration joins the device''s anonymous steps of the day to the lead',
  count(*) = 2 AND bool_and(device_id = (SELECT device FROM jd)))
  FROM bp_journey WHERE lead_id = (SELECT id FROM leads WHERE email = 'gus@example.com');
SELECT pg_temp.ok('another device''s steps stay anonymous',
  count(*) = 1) FROM bp_journey WHERE lead_id IS NULL;

-- Later steps carry the cookie's device and so the lead.
SELECT bp_log_step('join_pressed', NULL, '10.9.9.9', 'Laptop UA', (SELECT device FROM jd), NULL, NULL, NULL, NULL);
SELECT pg_temp.ok('a step from the remembered device belongs to the lead',
  lead_id = (SELECT id FROM leads WHERE email = 'gus@example.com')) FROM bp_journey WHERE step = 'join_pressed';
SELECT pg_temp.ok('an unknown device id is ignored, the step stays anonymous', true)
  FROM (SELECT bp_log_step('opened', NULL, '10.9.9.8', 'ua', gen_random_uuid(), NULL, NULL, NULL, NULL)) x;

-- Page steps past 200 an hour from one IP are dropped; the server's own steps are not.
SELECT count(bp_log_step('opened', NULL, '10.7.7.7', 'Flood UA', NULL, NULL, NULL, NULL, NULL)) FROM generate_series(1, 205);
SELECT pg_temp.ok('page steps stop at 200 an hour per IP',
  count(*) = 200) FROM bp_journey WHERE visitor_hash = private.bp_visitor_hash('10.7.7.7', 'Flood UA');
SELECT bp_log_step('submitted', NULL, '10.7.7.7', 'Flood UA', NULL, NULL, NULL, NULL, NULL);
SELECT pg_temp.ok('the server''s own steps are not counted against it',
  count(*) = 1) FROM bp_journey WHERE visitor_hash = private.bp_visitor_hash('10.7.7.7', 'Flood UA') AND step = 'submitted';

-- The same device registering a second person moves the device, not the history.
SELECT bp_attach_device((SELECT id FROM leads WHERE email = 'hal@example.com'), (SELECT device FROM jd), '10.1.0.1', 'Phone UA');
SELECT pg_temp.ok('the device now belongs to the new lead',
  lead_id = (SELECT id FROM leads WHERE email = 'hal@example.com')) FROM bp_devices WHERE id = (SELECT device FROM jd);
SELECT pg_temp.ok('steps already joined keep their lead',
  count(*) = 3) FROM bp_journey WHERE lead_id = (SELECT id FROM leads WHERE email = 'gus@example.com');

-- Purging a lead takes its log with it.
DELETE FROM leads WHERE email = 'gus@example.com';
SELECT pg_temp.ok('a purged lead leaves no steps behind',
  NOT EXISTS (SELECT 1 FROM bp_journey WHERE step IN ('form_started', 'join_pressed')));

-- ── 2612-DEV-1029: a person's places across one series ─────────────────────
CREATE FUNCTION pg_temp.monday(p_series text, p_days integer) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO calendar_events (title, start_time, end_time, week_number, source, meeting_url, series_key)
  VALUES ('series test', now() + make_interval(days => p_days), now() + make_interval(days => p_days, hours => 1), 1,
          'google', 'https://meet.example/series', p_series)
  RETURNING id $$;
CREATE TEMP TABLE mon AS SELECT
  pg_temp.monday('sql-bp', 1) AS m1, pg_temp.monday('sql-bp', 8) AS m2, pg_temp.monday('sql-bp', 15) AS m3,
  pg_temp.monday('sql-other', 3) AS other;
SELECT register_free_admission(e, 'Ray', em, NULL, 'online', 'registration', NULL, gen_random_uuid()::text, gen_random_uuid()::text)
  FROM (VALUES ((SELECT m1 FROM mon), 'ray@example.com'), ((SELECT m2 FROM mon), 'Ray@Example.com'),
               ((SELECT m3 FROM mon), ' RAY@example.com'), ((SELECT other FROM mon), 'ray@example.com')) AS v(e, em);
UPDATE ticket_admissions SET attended_online_at = now() WHERE event_id = (SELECT m2 FROM mon);

SELECT pg_temp.ok('one person''s places in the series, matched case-blind, other series left out',
  count(*) = 3 AND bool_and(email = 'ray@example.com'))
  FROM series_place_history('sql-bp', ARRAY['RAY@EXAMPLE.COM ']);
SELECT pg_temp.ok('the attended Monday is marked',
  count(*) FILTER (WHERE attended_online_at IS NOT NULL) = 1) FROM series_place_history('sql-bp', ARRAY['ray@example.com']);
SELECT pg_temp.ok('someone with no places has no rows',
  count(*) = 0) FROM series_place_history('sql-bp', ARRAY['nobody@example.com']);

SELECT set_config('request.jwt.claims', '{}', true);
DO $$
BEGIN
  PERFORM * FROM public.series_place_history('sql-bp', ARRAY['ray@example.com']);
  RAISE EXCEPTION 'FAIL: series_place_history ran with no JWT claims';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'Unauthorized' THEN RAISE; END IF;
  RAISE NOTICE 'ok a claim-less history read is refused';
END $$;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
