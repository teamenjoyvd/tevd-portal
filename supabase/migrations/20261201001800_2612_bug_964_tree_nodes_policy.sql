-- ROLLBACK: DROP POLICY "Members view own subtree" ON public.tree_nodes;
--           CREATE POLICY "Members view own subtree" ON public.tree_nodes FOR SELECT
--             USING (is_admin() OR EXISTS (SELECT 1 FROM tree_nodes viewer
--               WHERE viewer.profile_id = get_my_profile_id() AND tree_nodes.path <@ viewer.path));
--           DROP POLICY "Members see downline profiles" ON public.profiles;
--           CREATE POLICY "Members see downline profiles" ON public.profiles FOR SELECT
--             USING (EXISTS (SELECT 1 FROM tree_nodes viewer JOIN tree_nodes target ON target.path <@ viewer.path
--               WHERE viewer.profile_id = get_my_profile_id() AND target.profile_id = profiles.id));
--           DROP FUNCTION public.get_my_tree_path();
-- ============================================================
-- [2612-DEV-964] tree_nodes policy without self-recursion (fixes #922)
--
-- "Members view own subtree" looked up the viewer's own node in tree_nodes,
-- so Postgres applied the same policy again and raised "infinite recursion
-- detected in policy for relation tree_nodes" for every signed-in reader that
-- was not an admin. "Members see downline profiles" reads tree_nodes too, so
-- any authenticated read of profiles raised as well. Server routes use the
-- service role and were unaffected; RLS is defence in depth (ADR-002).
--
-- get_my_tree_path() is SECURITY DEFINER, so its lookup skips RLS and the
-- policies no longer refer to themselves. It reads only the caller's own row,
-- identified by the JWT claim, so it reveals nothing the caller could not see.
-- Added to the Pattern A helpers (DECISIONS.md, ADR-011 helper table).
-- ============================================================

CREATE FUNCTION public.get_my_tree_path() RETURNS ltree
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT t.path FROM tree_nodes t
  JOIN profiles p ON p.id = t.profile_id
  WHERE p.clerk_id = get_my_clerk_id()
  LIMIT 1
$$;
-- Every role that can reach these policies must be able to call it, or a read
-- by that role errors instead of returning no rows. With no claim it returns NULL.
REVOKE ALL ON FUNCTION public.get_my_tree_path() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_tree_path() TO anon, authenticated, service_role;

DROP POLICY "Members view own subtree" ON public.tree_nodes;
CREATE POLICY "Members view own subtree" ON public.tree_nodes FOR SELECT
  USING (is_admin() OR path <@ get_my_tree_path());

DROP POLICY "Members see downline profiles" ON public.profiles;
CREATE POLICY "Members see downline profiles" ON public.profiles FOR SELECT
  USING (EXISTS (SELECT 1 FROM tree_nodes target
    WHERE target.profile_id = profiles.id AND target.path <@ get_my_tree_path()));
