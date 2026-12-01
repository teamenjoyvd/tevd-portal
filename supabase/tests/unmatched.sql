-- 2612-DEV-936: unmatched Zoom participants. Run by scripts/test-ticket-sql.mjs
-- inside BEGIN ... ROLLBACK. Every check raises on failure.
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);

CREATE FUNCTION pg_temp.ok(p_label text, p_cond boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'FAIL: %', p_label; END IF;
  RAISE NOTICE 'ok %', p_label;
END $$;
CREATE FUNCTION pg_temp.state(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN EXECUTE p_sql; RETURN 'none'; EXCEPTION WHEN OTHERS THEN RETURN SQLSTATE; END $$;

INSERT INTO profiles (clerk_id, first_name, last_name, role) VALUES ('um-admin', 'Ad', 'Min', 'admin');
CREATE TEMP TABLE pp AS SELECT id FROM profiles WHERE clerk_id = 'um-admin';

CREATE FUNCTION pg_temp.event(p_end interval) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO calendar_events (title, start_time, end_time, week_number, source)
  VALUES ('unmatched test', now() - p_end - interval '1 hour', now() - p_end, 1, 'portal') RETURNING id $$;
CREATE TEMP TABLE ev AS SELECT pg_temp.event('1 hour') AS e1, pg_temp.event('1 hour') AS e2, pg_temp.event('91 days') AS old;

INSERT INTO ticket_products (kind, event_id, price_cents, entries) SELECT 'free_registration', e1, 0, 1 FROM ev;
INSERT INTO ticket_products (kind, event_id, price_cents, entries) SELECT 'free_registration', e2, 0, 1 FROM ev;
CREATE FUNCTION pg_temp.adm(p_event uuid, p_name text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_pass uuid; v_adm uuid;
BEGIN
  INSERT INTO ticket_passes (product_id, holder_name, holder_email, entries_total, expires_at, unlock_code, qr_token, status)
  VALUES ((SELECT id FROM ticket_products WHERE event_id = p_event), p_name, lower(p_name) || '@example.com', 1,
          now() + interval '30 days', gen_random_uuid()::text, gen_random_uuid()::text, 'active') RETURNING id INTO v_pass;
  INSERT INTO ticket_admissions (pass_id, event_id, attendee_name, attendee_email, mode, status, admitted_via, participated_minutes)
  VALUES (v_pass, p_event, p_name, lower(p_name) || '@example.com', 'online', 'active', 'registration', 5) RETURNING id INTO v_adm;
  RETURN v_adm;
END $$;
CREATE TEMP TABLE a AS SELECT pg_temp.adm(e1, 'Ann') AS ann, pg_temp.adm(e2, 'Bea') AS bea FROM ev;

INSERT INTO zoom_unmatched_participants (event_id, person_key, name, email, minutes)
  SELECT e1, 'email:work@example.com', 'Ann at work', 'work@example.com', 40 FROM ev UNION ALL
  SELECT e1, 'name:host', 'Host', NULL, 60 FROM ev UNION ALL
  SELECT e1, 'name:friend', 'Friend', NULL, 30 FROM ev UNION ALL
  SELECT old, 'name:long ago', 'Long ago', NULL, 10 FROM ev;
CREATE FUNCTION pg_temp.row_id(p_key text) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM zoom_unmatched_participants WHERE person_key = p_key $$;

SELECT pg_temp.ok('one row per person per event',
  pg_temp.state($q$INSERT INTO zoom_unmatched_participants (event_id, person_key, name, minutes)
    SELECT e1, 'name:host', 'Host', 1 FROM ev$q$) = '23505');

-- Attach
SELECT pg_temp.ok('attaching to an admission of another event is refused',
  resolve_unmatched_participant(pg_temp.row_id('email:work@example.com'), 'attach', (SELECT bea FROM a), (SELECT id FROM pp)) = 'wrong_event');
SELECT pg_temp.ok('and leaves the row open',
  (SELECT status FROM zoom_unmatched_participants WHERE person_key = 'email:work@example.com') = 'new');
SELECT pg_temp.ok('attach adds the minutes to the person',
  resolve_unmatched_participant(pg_temp.row_id('email:work@example.com'), 'attach', (SELECT ann FROM a), (SELECT id FROM pp)) = 'attached');
SELECT pg_temp.ok('the admission now has 5 + 40 minutes and a join time',
  participated_minutes = 45 AND attended_online_at IS NOT NULL) FROM ticket_admissions WHERE id = (SELECT ann FROM a);
SELECT pg_temp.ok('the row records who and which admission',
  status = 'attached' AND admission_id = (SELECT ann FROM a) AND resolved_by = (SELECT id FROM pp) AND resolved_at IS NOT NULL)
  FROM zoom_unmatched_participants WHERE person_key = 'email:work@example.com';
SELECT pg_temp.ok('a second decision on the same row does nothing',
  resolve_unmatched_participant(pg_temp.row_id('email:work@example.com'), 'attach', (SELECT ann FROM a), NULL) = 'already_resolved');
SELECT pg_temp.ok('so the minutes are not added twice',
  (SELECT participated_minutes FROM ticket_admissions WHERE id = (SELECT ann FROM a)) = 45);

-- Walk-in and ignore
SELECT pg_temp.ok('walk-in', resolve_unmatched_participant(pg_temp.row_id('name:friend'), 'walk_in', NULL, NULL) = 'walk_in');
SELECT pg_temp.ok('ignore', resolve_unmatched_participant(pg_temp.row_id('name:host'), 'ignore', NULL, NULL) = 'ignored');
SELECT pg_temp.ok('statuses stored',
  (SELECT array_agg(status ORDER BY person_key) FROM zoom_unmatched_participants WHERE event_id = (SELECT e1 FROM ev))
  = ARRAY['attached', 'walk_in', 'ignored']);
SELECT pg_temp.ok('unknown action is an error',
  pg_temp.state(format('SELECT resolve_unmatched_participant(%L, %L, NULL, NULL)', pg_temp.row_id('name:long ago'), 'merge')) = 'P0001');
SELECT pg_temp.ok('unknown row', resolve_unmatched_participant(gen_random_uuid(), 'ignore', NULL, NULL) = 'not_found');

-- Retention: the scheduled purge deletes rows 90 days after the event.
SELECT pg_temp.ok('the purge is scheduled daily',
  EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'zoom-unmatched-purge' AND schedule = '45 3 * * *'));
DO $$ BEGIN EXECUTE (SELECT command FROM cron.job WHERE jobname = 'zoom-unmatched-purge'); END $$;
SELECT pg_temp.ok('the purge removes the old event''s row only',
  NOT EXISTS (SELECT 1 FROM zoom_unmatched_participants WHERE person_key = 'name:long ago')
  AND (SELECT count(*) FROM zoom_unmatched_participants WHERE event_id = (SELECT e1 FROM ev)) = 3);

-- Access: RLS on, admin-only reads, no writes for clients; the function is service-only.
SELECT pg_temp.ok('RLS is on', (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.zoom_unmatched_participants'::regclass));
-- Supabase grants table privileges back after migrations (a from-scratch
-- replay shows it), so these check what RLS lets through, with the grants in
-- place: that is the real gate.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.zoom_unmatched_participants TO anon, authenticated;
CREATE FUNCTION pg_temp.as_client(p_role text, p_sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE n bigint;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('role', p_role, 'user_id', 'nobody-' || p_role)::text, true);
  BEGIN
    EXECUTE format('SET LOCAL ROLE %I', p_role);
    EXECUTE p_sql;
    GET DIAGNOSTICS n = ROW_COUNT;
  EXCEPTION WHEN insufficient_privilege THEN
    RESET ROLE;
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
    RETURN 'refused';
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  RETURN n::text;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.as_client(text, text) TO anon, authenticated;
SELECT pg_temp.ok('anon reads no rows', pg_temp.as_client('anon', 'SELECT * FROM public.zoom_unmatched_participants') IN ('0', 'refused'));
SELECT pg_temp.ok('a non-admin reads no rows', pg_temp.as_client('authenticated', 'SELECT * FROM public.zoom_unmatched_participants') IN ('0', 'refused'));
SELECT pg_temp.ok('a client cannot add a row', pg_temp.as_client('authenticated',
  format('INSERT INTO public.zoom_unmatched_participants (event_id, person_key, name, minutes) VALUES (%L, ''name:x'', ''X'', 1)', (SELECT e1 FROM ev))) = 'refused');
SELECT pg_temp.ok('a client changes no row', pg_temp.as_client('authenticated', 'UPDATE public.zoom_unmatched_participants SET minutes = 999') IN ('0', 'refused'));
SELECT pg_temp.ok('a client deletes no row', pg_temp.as_client('authenticated', 'DELETE FROM public.zoom_unmatched_participants') IN ('0', 'refused'));
SELECT pg_temp.ok('the rows are all still there', (SELECT count(*) FROM zoom_unmatched_participants WHERE event_id = (SELECT e1 FROM ev)) = 3
  AND NOT EXISTS (SELECT 1 FROM zoom_unmatched_participants WHERE minutes = 999));
SELECT set_config('request.jwt.claims', '{"role":"authenticated"}', true);
DO $$
BEGIN
  PERFORM resolve_unmatched_participant(gen_random_uuid(), 'ignore', NULL, NULL);
  RAISE EXCEPTION 'FAIL: a non-service role was let through';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM LIKE 'FAIL:%' THEN RAISE; END IF;
  RAISE NOTICE 'ok resolve refuses a non-service role';
END $$;
