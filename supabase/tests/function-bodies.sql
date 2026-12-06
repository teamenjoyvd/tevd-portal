-- 2612-DEV-1002. Every LANGUAGE sql function in public must still compile.
-- Postgres checks a SQL function body only when it is created, and does not
-- record the tables and views it names as dependencies: dropping one of them
-- succeeds and the function fails at call time (get_event_years after #873).
-- Re-running each definition re-checks its body against today's schema.
-- Run by scripts/test-ticket-sql.mjs inside BEGIN ... ROLLBACK.
SET LOCAL check_function_bodies = on;

DO $$
DECLARE
  f record;
  n int := 0;
BEGIN
  FOR f IN
    SELECT p.oid, p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace ns ON ns.oid = p.pronamespace
    JOIN pg_language l ON l.oid = p.prolang
    LEFT JOIN pg_depend d ON d.objid = p.oid AND d.deptype = 'e'
    WHERE ns.nspname = 'public' AND l.lanname = 'sql' AND p.prokind = 'f' AND d.objid IS NULL
  LOOP
    BEGIN
      EXECUTE pg_get_functiondef(f.oid);
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'FAIL: % no longer compiles: %', f.sig, SQLERRM;
    END;
    n := n + 1;
  END LOOP;
  IF n = 0 THEN RAISE EXCEPTION 'FAIL: no SQL functions found to check'; END IF;
  RAISE NOTICE 'ok % SQL function bodies compile', n;
END $$;

SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
CREATE FUNCTION pg_temp.ok(p_label text, p_cond boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'FAIL: %', p_label; END IF;
  RAISE NOTICE 'ok %', p_label;
END $$;

-- get_event_years: years of non-cancelled events that have role slots.
CREATE TEMP TABLE fb_ev AS
WITH ins AS (
  INSERT INTO calendar_events (title, start_time, end_time, week_number, source, cancelled_at, cancelled_source, cancel_finalise_at) VALUES
    ('fb slots 2031',     '2031-03-01 18:00+00', '2031-03-01 19:00+00', 1, 'portal', NULL, NULL, NULL),
    ('fb cancelled 2032', '2032-03-01 18:00+00', '2032-03-01 19:00+00', 1, 'portal', now(), 'admin', now()),
    ('fb no slots 2033',  '2033-03-01 18:00+00', '2033-03-01 19:00+00', 1, 'portal', NULL, NULL, NULL)
  RETURNING id, title
) SELECT * FROM ins;
-- Insert triggers may add default slots: make the slot state explicit.
DELETE FROM event_role_slots WHERE event_id IN (SELECT id FROM fb_ev);
INSERT INTO event_role_slots (event_id, role_label)
SELECT id, 'HOST' FROM fb_ev WHERE title IN ('fb slots 2031', 'fb cancelled 2032');

SELECT pg_temp.ok('get_event_years lists a year with a slotted, live event',
  2031 IN (SELECT year FROM public.get_event_years()));
SELECT pg_temp.ok('get_event_years skips a cancelled event',
  2032 NOT IN (SELECT year FROM public.get_event_years()));
SELECT pg_temp.ok('get_event_years skips an event without role slots',
  2033 NOT IN (SELECT year FROM public.get_event_years()));
SELECT pg_temp.ok('get_event_years is newest first',
  (SELECT array_agg(year) FROM public.get_event_years())
    = (SELECT array_agg(year ORDER BY year DESC) FROM public.get_event_years()));
