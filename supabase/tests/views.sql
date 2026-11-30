-- 2612-DEV-915, 918. Views in public run with the caller's rights; tables have RLS on.
-- Run by scripts/test-ticket-sql.mjs inside BEGIN ... ROLLBACK.
-- Every check raises on failure, so psql ON_ERROR_STOP is the test result.

CREATE FUNCTION pg_temp.ok(p_label text, p_cond boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'FAIL: %', p_label; END IF;
  RAISE NOTICE 'ok %', p_label;
END $$;

-- A view owned by postgres skips RLS unless it runs as the caller. Grants on
-- hosted Supabase have come back after a REVOKE, so this is the guard.
SELECT pg_temp.ok(
  'every view in public is security_invoker (offenders: '
    || coalesce(string_agg(c.relname, ', '), 'none') || ')',
  count(*) = 0)
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'v'
  AND NOT coalesce('security_invoker=true' = ANY (c.reloptions)
               OR 'security_invoker=on' = ANY (c.reloptions), false);

-- 2612-DEV-918: every table in public has row-level security on. A table
-- with it off is open to the anonymous API whenever a grant exists.
SELECT pg_temp.ok(
  'every table in public has RLS on (offenders: '
    || coalesce(string_agg(c.relname, ', '), 'none') || ')',
  count(*) = 0)
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity;

-- Seed one history row so an empty result proves something.
INSERT INTO profiles (clerk_id, first_name, last_name, role, abo_number)
VALUES ('vw-member', 'Vi', 'Ew', 'member', '9200001');
UPDATE profiles SET abo_number = '9200002' WHERE clerk_id = 'vw-member';
SELECT pg_temp.ok('the seed produced history',
  (SELECT count(*) FROM public.v_member_history h JOIN profiles p ON p.id = h.profile_id WHERE p.clerk_id = 'vw-member') > 0);

-- Even with a grant restored, anon gets nothing: no rows, or a refusal from
-- the base tables' RLS (today the tree_nodes policy raises for any non-service
-- reader of profiles, which also fails closed).
CREATE FUNCTION pg_temp.anon_rows(p_view text) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE n bigint;
BEGIN
  EXECUTE format('SELECT count(*) FROM public.%I', p_view) INTO n;
  RETURN n;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'anon read of % refused: %', p_view, SQLERRM;
  RETURN 0;
END $$;
GRANT SELECT ON public.v_member_history, public.member_roles_history TO anon;
SET LOCAL ROLE anon;
SELECT pg_temp.ok('anon reads no member history even when granted', pg_temp.anon_rows('v_member_history') = 0);
SELECT pg_temp.ok('anon reads no role history even when granted', pg_temp.anon_rows('member_roles_history') = 0);
RESET ROLE;
