-- 2612-DEV-1006. SECURITY DEFINER guards fail closed with no JWT claims.
-- `auth.role() <> 'service_role'` is NULL when there are no claims, and IF
-- treats NULL as false, so that guard lets a claim-less caller through (#764).
-- Run by scripts/test-ticket-sql.mjs inside BEGIN ... ROLLBACK.
CREATE FUNCTION pg_temp.ok(p_label text, p_cond boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'FAIL: %', p_label; END IF;
  RAISE NOTICE 'ok %', p_label;
END $$;

SELECT pg_temp.ok(
  'no function guards with auth.role() <> or != (use IS DISTINCT FROM): '
    || coalesce((
      SELECT string_agg(p.oid::regprocedure::text, ', ')
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname IN ('public', 'private') AND p.prosrc ~* 'auth\.role\(\)\s*(<>|!=)'
    ), 'none'),
  NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('public', 'private') AND p.prosrc ~* 'auth\.role\(\)\s*(<>|!=)'
  ));

-- A call with no claims at all is refused; the service role still passes.
SELECT set_config('request.jwt.claims', '{}', true);
DO $$
BEGIN
  PERFORM public.release_los_submissions(ARRAY[]::uuid[]);
  RAISE EXCEPTION 'FAIL: release_los_submissions ran with no JWT claims';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'Unauthorized' THEN RAISE; END IF;
  RAISE NOTICE 'ok a claim-less call is refused';
END $$;

SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT pg_temp.ok('the service role passes the same guard',
  public.release_los_submissions(ARRAY[]::uuid[]) = 0);

-- 2612-DEV-1032. REVOKE is not load-bearing (Supabase re-grants EXECUTE after
-- migrations), so every SECURITY DEFINER function the API can reach needs an
-- in-body guard. The exceptions below are reached only from triggers, cron or
-- other functions with no JWT claims, or are Pattern A helpers. A new definer
-- function with no guard fails here until it gets one or is listed with a reason.
SELECT pg_temp.ok(
  'every definer function has an in-body guard or a listed reason; unguarded: '
    || coalesce((
      SELECT string_agg(p.oid::regprocedure::text, ', ')
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.prosecdef AND p.prorettype <> 'trigger'::regtype
        AND p.prosrc !~* '(auth\.role\(\)\s+IS DISTINCT FROM|Unauthorized)'
        AND p.oid::regprocedure::text NOT IN (
          'get_my_tree_path()',                       -- Pattern A helper
          'get_core_ancestors(uuid)',                 -- notification triggers
          'run_los_digest()',                         -- pg_cron, no claims
          'get_payable_beneficiaries(uuid,uuid)',     -- reached from can_pay_for
          'can_pay_for(uuid,uuid)',                   -- payment writers
          'in_person_seats_taken(uuid,uuid)',         -- ticket_admit
          'fn_schedule_admission_reminders_record(uuid,timestamp with time zone,text)' -- triggers
        )
    ), 'none'),
  NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prosecdef AND p.prorettype <> 'trigger'::regtype
      AND p.prosrc !~* '(auth\.role\(\)\s+IS DISTINCT FROM|Unauthorized)'
      AND p.oid::regprocedure::text NOT IN (
        'get_my_tree_path()', 'get_core_ancestors(uuid)', 'run_los_digest()',
        'get_payable_beneficiaries(uuid,uuid)', 'can_pay_for(uuid,uuid)',
        'in_person_seats_taken(uuid,uuid)',
        'fn_schedule_admission_reminders_record(uuid,timestamp with time zone,text)')
  ));

-- The seven guarded in 2612-DEV-1032 refuse a claim-less call.
SELECT set_config('request.jwt.claims', '{}', true);
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'SELECT public.import_los_members(''[]''::jsonb, NULL::uuid)',
    'SELECT public.import_los_members(rows => ''[]''::jsonb)',
    'SELECT public.upsert_tree_node(gen_random_uuid(), NULL, NULL)',
    'SELECT public.pin_social_post(gen_random_uuid())',
    'SELECT * FROM public.get_los_members_with_profiles()',
    'SELECT * FROM public.get_trip_team_attendees(gen_random_uuid(), gen_random_uuid())',
    'SELECT * FROM public.vault_read_secrets()'
  ] LOOP
    BEGIN
      EXECUTE f;
      RAISE EXCEPTION 'FAIL: ran with no JWT claims: %', f;
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'Unauthorized' THEN RAISE; END IF;
      RAISE NOTICE 'ok a claim-less call is refused: %', f;
    END;
  END LOOP;
END $$;

-- The service role still reads and writes through them.
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT pg_temp.ok('service role reads the LOS list',
  (SELECT count(*) >= 0 FROM public.get_los_members_with_profiles()));
SELECT pg_temp.ok('service role runs an empty LOS import',
  (public.import_los_members('[]'::jsonb, NULL::uuid) ->> 'inserted')::int = 0);
SELECT pg_temp.ok('service role reads the vault list',
  (SELECT count(*) >= 0 FROM public.vault_read_secrets()));
