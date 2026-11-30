-- 2612-DEV-915: lock down the two remaining views in public.
--
-- v_member_history and member_roles_history are owned by postgres and ran with
-- the owner's rights, so they skipped RLS on profiles_audit, role_change_audit,
-- profiles and event_role_requests. 20260707120300 (audit #478) revoked SELECT
-- from anon/authenticated, but the grant came back on hosted DEV
-- (v_member_history answered the anonymous API with 9 rows). A REVOKE alone
-- does not hold, so the views now run with the caller's rights: if a grant
-- returns, the base tables' RLS still applies (nothing for anon; the audit
-- tables only for admins).
--
-- The only app reader, member_roles_history on /roles, uses the service role
-- (app/(dashboard)/roles/page.tsx), which bypasses RLS and is unaffected.
--
-- ROLLBACK:
--   ALTER VIEW public.v_member_history RESET (security_invoker);
--   ALTER VIEW public.member_roles_history RESET (security_invoker);

ALTER VIEW public.v_member_history SET (security_invoker = true);
ALTER VIEW public.member_roles_history SET (security_invoker = true);

REVOKE ALL ON public.v_member_history FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.member_roles_history FROM PUBLIC, anon, authenticated;
