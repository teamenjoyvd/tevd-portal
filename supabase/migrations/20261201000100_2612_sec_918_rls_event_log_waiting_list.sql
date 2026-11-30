-- 2612-DEV-918: turn row-level security on for the two public tables that had
-- it off.
--
-- member_event_log (20260510000200) and waiting_list (20260504000000) were
-- created with DISABLE ROW LEVEL SECURITY, and anon/authenticated held every
-- privilege, so the anonymous API could read, write and delete them on DEV.
-- member_event_log holds spouse-link and ABO-verification events.
--
-- No policies: every reader and writer uses the service role (withProfile,
-- lib/abo/verifyAbo.ts, app/api/admin/event-log), which bypasses RLS.
--
-- ROLLBACK:
--   ALTER TABLE public.member_event_log DISABLE ROW LEVEL SECURITY;
--   ALTER TABLE public.waiting_list DISABLE ROW LEVEL SECURITY;

ALTER TABLE public.member_event_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.waiting_list ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.member_event_log FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.waiting_list FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE public.waiting_list IS 'ORPHANED: RLS on, no policy, never wired to any code. See issues #495, #918.';
