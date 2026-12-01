-- 2612-DEV-921: invite-link opens. Run by scripts/test-ticket-sql.mjs inside
-- BEGIN ... ROLLBACK. Every check raises on failure.

CREATE FUNCTION pg_temp.ok(p_label text, p_cond boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'FAIL: %', p_label; END IF;
  RAISE NOTICE 'ok %', p_label;
END $$;

-- The daily secret is out of the API's reach.
SELECT pg_temp.ok('anon cannot use the private schema', NOT has_schema_privilege('anon', 'private', 'USAGE'));
SELECT pg_temp.ok('authenticated cannot use the private schema', NOT has_schema_privilege('authenticated', 'private', 'USAGE'));
SELECT pg_temp.ok('authenticated cannot read visit_salt', NOT has_table_privilege('authenticated', 'private.visit_salt', 'SELECT'));
-- Grants on public tables and functions come back on Supabase after a REVOKE
-- (docs/ai/GOTCHAS.md), so anon is tested by what it gets, not by privileges:
-- RLS and the function's own guard are the gates.

INSERT INTO profiles (clerk_id, first_name, last_name, role, abo_number) VALUES
  ('sv-owner', 'Own', 'Er', 'member', '9210001'),
  ('sv-other', 'Oth', 'Er', 'member', '9210002');
CREATE FUNCTION pg_temp.pid(p text) RETURNS uuid LANGUAGE sql AS $$ SELECT id FROM profiles WHERE clerk_id = p $$;
CREATE TEMP TABLE ev AS
  WITH e AS (
    INSERT INTO calendar_events (title, start_time, end_time, week_number, source)
    VALUES ('visit test', now() + interval '1 day', now() + interval '1 day 1 hour', 1, 'portal') RETURNING id)
  SELECT id FROM e;
INSERT INTO event_share_links (event_id, profile_id, token, share_method)
  SELECT id, pg_temp.pid('sv-owner'), 'sv-link', 'clipboard' FROM ev;
INSERT INTO event_share_links (event_id, profile_id, token, share_method, revoked_at)
  SELECT id, pg_temp.pid('sv-owner'), 'sv-revoked', 'clipboard', now() FROM ev;
CREATE FUNCTION pg_temp.visits() RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM share_link_visits v JOIN event_share_links l ON l.id = v.link_id WHERE l.token = 'sv-link' $$;
CREATE FUNCTION pg_temp.opens() RETURNS bigint LANGUAGE sql AS $$
  SELECT coalesce(sum(opens), 0) FROM share_link_visits v JOIN event_share_links l ON l.id = v.link_id WHERE l.token = 'sv-link' $$;

-- Guard: only the service role records, even with EXECUTE granted.
GRANT EXECUTE ON FUNCTION public.record_share_link_visit(text, text, text, uuid) TO anon, authenticated;
CREATE FUNCTION pg_temp.refused(p_role text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('role', p_role)::text, true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  PERFORM public.record_share_link_visit('sv-link', '1.2.3.4', 'ua', NULL);
  RESET ROLE;
  RETURN false;
EXCEPTION WHEN insufficient_privilege THEN
  RETURN true;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.refused(text) TO anon, authenticated;
SELECT pg_temp.ok('anon is refused', pg_temp.refused('anon'));
SELECT pg_temp.ok('authenticated is refused', pg_temp.refused('authenticated'));

SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
-- A salt from an earlier day is deleted on the next anonymous open.
INSERT INTO private.visit_salt (day, salt) VALUES (current_date - 3, 'old') ON CONFLICT DO NOTHING;

SELECT pg_temp.ok('a guest open counts', record_share_link_visit('sv-link', '1.2.3.4', 'Firefox', NULL));
SELECT record_share_link_visit('sv-link', '1.2.3.4', 'Firefox', NULL);
SELECT pg_temp.ok('the same visitor again is one visitor, two opens', pg_temp.visits() = 1 AND pg_temp.opens() = 2);
SELECT record_share_link_visit('sv-link', '1.2.3.4', 'Safari', NULL);
SELECT pg_temp.ok('another browser on the same IP is a second visitor', pg_temp.visits() = 2);
SELECT pg_temp.ok('the hash does not contain the IP',
  NOT EXISTS (SELECT 1 FROM share_link_visits WHERE visitor_hash LIKE '%1.2.3.4%'));
SELECT pg_temp.ok('one salt, today''s',
  (SELECT count(*) FROM private.visit_salt) = 1
  AND (SELECT day FROM private.visit_salt) = (now() AT TIME ZONE 'Europe/Sofia')::date);

SELECT record_share_link_visit('sv-link', '9.9.9.9', 'Chrome', pg_temp.pid('sv-other'));
SELECT pg_temp.ok('a signed-in member is keyed by profile',
  EXISTS (SELECT 1 FROM share_link_visits WHERE visitor_hash = 'profile:' || pg_temp.pid('sv-other')
                AND profile_id = pg_temp.pid('sv-other')));
SELECT pg_temp.ok('the owner opening their own link does not count',
  NOT record_share_link_visit('sv-link', '5.5.5.5', 'Chrome', pg_temp.pid('sv-owner')));
SELECT pg_temp.ok('three visitors in all', pg_temp.visits() = 3);
SELECT pg_temp.ok('a revoked link does not count', NOT record_share_link_visit('sv-revoked', '1.2.3.4', 'Firefox', NULL));
SELECT pg_temp.ok('an unknown token does not count', NOT record_share_link_visit('no-such-token', '1.2.3.4', 'Firefox', NULL));

-- Reads. The policy lets admins and the link's owner read. Under the
-- authenticated role any read of profiles currently errors (the tree_nodes
-- policy recurses, 2612-DEV-922), so a member read is
-- counted as 0 rows on error: it must never return rows. The owner half is
-- pinned by the policy's text.
CREATE FUNCTION pg_temp.seen_as(p_clerk text) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE n bigint;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'user_id', p_clerk)::text, true);
  BEGIN
    SET LOCAL ROLE authenticated;
    SELECT count(*) INTO n FROM public.share_link_visits;
  EXCEPTION WHEN OTHERS THEN n := 0;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  RETURN n;
END $$;
SELECT pg_temp.ok('another member sees no visits', pg_temp.seen_as('sv-other') = 0);
GRANT SELECT ON public.share_link_visits TO anon;
CREATE FUNCTION pg_temp.anon_rows() RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE n bigint;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
  BEGIN
    SET LOCAL ROLE anon;
    SELECT count(*) INTO n FROM public.share_link_visits;
  EXCEPTION WHEN OTHERS THEN n := 0;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  RETURN n;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.anon_rows() TO anon;
SELECT pg_temp.ok('anon reads no visits even with a grant', pg_temp.anon_rows() = 0);
SELECT pg_temp.ok('the read policy is admins or the link owner',
  (SELECT pg_get_expr(polqual, polrelid) FROM pg_policy
   WHERE polrelid = 'public.share_link_visits'::regclass AND polname = 'share_link_visits_select')
  = '(is_admin() OR (owner_id = get_my_profile_id()))');
SELECT pg_temp.ok('each visit carries its link owner',
  NOT EXISTS (SELECT 1 FROM share_link_visits v JOIN event_share_links l ON l.id = v.link_id WHERE v.owner_id IS DISTINCT FROM l.profile_id));

-- 2612-DEV-938: visits older than 13 months shrink to one row per link and day.
CREATE TEMP TABLE lk AS SELECT id FROM event_share_links WHERE token = 'sv-link';
INSERT INTO share_link_visits (link_id, visit_day, visitor_hash, owner_id, profile_id, opens)
SELECT lk.id, d.day, d.hash, pg_temp.pid('sv-owner'), CASE WHEN d.member THEN pg_temp.pid('sv-other') END, d.opens
FROM lk, (VALUES
  ('2024-01-10'::date, 'g1', false, 3),
  ('2024-01-10'::date, 'g2', false, 1),
  ('2024-01-10'::date, 'm-a', true, 1),
  ('2024-01-10'::date, 'm-b', true, 2),   -- the same member twice that day: one visitor
  ('2024-01-11'::date, 'g1', false, 1)
) AS d(day, hash, member, opens);
CREATE FUNCTION pg_temp.day_row(p_day date) RETURNS share_link_visits LANGUAGE sql AS $$
  SELECT v.* FROM share_link_visits v JOIN lk ON lk.id = v.link_id WHERE v.visit_day = p_day AND v.visitor_hash = 'day' $$;
SELECT pg_temp.ok('live rows stand for one visitor', NOT EXISTS (SELECT 1 FROM share_link_visits WHERE visitor_hash <> 'day' AND visitors <> 1));
SELECT pg_temp.ok('the roll-up made two day rows', private.rollup_share_link_visits() = 2);
SELECT pg_temp.ok('a day keeps its opens and distinct visitors',
  (pg_temp.day_row('2024-01-10')).opens = 7 AND (pg_temp.day_row('2024-01-10')).visitors = 3);
SELECT pg_temp.ok('the day row forgets who', (pg_temp.day_row('2024-01-10')).profile_id IS NULL);
SELECT pg_temp.ok('no per-visitor row is left before the cutoff',
  NOT EXISTS (SELECT 1 FROM share_link_visits WHERE visit_day < '2025-01-01' AND visitor_hash <> 'day'));
SELECT pg_temp.ok('recent visits are untouched', pg_temp.visits() > 2);
INSERT INTO share_link_visits (link_id, visit_day, visitor_hash, owner_id, opens)
  SELECT id, '2024-01-11', 'late', pg_temp.pid('sv-owner'), 2 FROM lk;
SELECT private.rollup_share_link_visits();
SELECT pg_temp.ok('a second run adds to the day row', (pg_temp.day_row('2024-01-11')).opens = 3 AND (pg_temp.day_row('2024-01-11')).visitors = 2);
SELECT pg_temp.ok('clients cannot run the roll-up', NOT has_function_privilege('authenticated', 'private.rollup_share_link_visits(date)', 'EXECUTE'));
SELECT pg_temp.ok('the roll-up runs daily', EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'share-visits-rollup'));
