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
