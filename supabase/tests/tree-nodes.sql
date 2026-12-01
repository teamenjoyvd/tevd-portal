-- 2612-DEV-964 (#922). The tree_nodes and downline-profiles policies no longer
-- recurse: a signed-in member reads their own subtree and nothing outside it.
-- Run by scripts/test-ticket-sql.mjs inside BEGIN ... ROLLBACK.
-- Every check raises on failure, so psql ON_ERROR_STOP is the test result.

CREATE FUNCTION pg_temp.ok(p_label text, p_cond boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_cond IS NOT TRUE THEN RAISE EXCEPTION 'FAIL: %', p_label; END IF;
  RAISE NOTICE 'ok %', p_label;
END $$;

INSERT INTO profiles (clerk_id, first_name, last_name, role, abo_number) VALUES
  ('tn-top', 'Top', 'Node', 'member', '9300001'),
  ('tn-down', 'Down', 'Line', 'member', '9300002'),
  ('tn-other', 'Other', 'Tree', 'member', '9300003'),
  ('tn-loose', 'No', 'Node', 'member', '9300004');
INSERT INTO tree_nodes (profile_id, path, depth)
SELECT id, v.path::ltree, v.depth FROM profiles p
JOIN (VALUES ('tn-top', 'tn9300001', 0), ('tn-down', 'tn9300001.tn9300002', 1), ('tn-other', 'tn9300003', 0))
  AS v(clerk, path, depth) ON v.clerk = p.clerk_id;

-- Counts only this test's rows, read as p_role with p_clerk's claims. No
-- exception handler: a policy error fails the test.
CREATE FUNCTION pg_temp.seen(p_role text, p_clerk text, p_table text) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE n bigint;
BEGIN
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_clerk IS NULL THEN json_build_object('role', p_role)
         ELSE json_build_object('role', p_role, 'user_id', p_clerk) END::text, true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  IF p_table = 'tree_nodes' THEN
    SELECT count(*) INTO n FROM public.tree_nodes WHERE path::text LIKE 'tn93%';
  ELSE
    SELECT count(*) INTO n FROM public.profiles WHERE clerk_id LIKE 'tn-%';
  END IF;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  RETURN n;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.seen(text, text, text) TO anon, authenticated;

SELECT pg_temp.ok('the top of a tree reads its node and its downline', pg_temp.seen('authenticated', 'tn-top', 'tree_nodes') = 2);
SELECT pg_temp.ok('a downline member reads only their own node', pg_temp.seen('authenticated', 'tn-down', 'tree_nodes') = 1);
SELECT pg_temp.ok('another tree reads only its own node', pg_temp.seen('authenticated', 'tn-other', 'tree_nodes') = 1);
SELECT pg_temp.ok('a member with no node reads none', pg_temp.seen('authenticated', 'tn-loose', 'tree_nodes') = 0);
SELECT pg_temp.ok('anon reads no nodes, without an error', pg_temp.seen('anon', NULL, 'tree_nodes') = 0);

SELECT pg_temp.ok('the top of a tree reads its own and its downline profile', pg_temp.seen('authenticated', 'tn-top', 'profiles') = 2);
SELECT pg_temp.ok('a downline member reads only their own profile', pg_temp.seen('authenticated', 'tn-down', 'profiles') = 1);
SELECT pg_temp.ok('a member with no node reads only their own profile', pg_temp.seen('authenticated', 'tn-loose', 'profiles') = 1);
SELECT pg_temp.ok('anon reads no profiles, without an error', pg_temp.seen('anon', NULL, 'profiles') = 0);

SELECT pg_temp.ok('no tree_nodes policy selects from tree_nodes',
  NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'public.tree_nodes'::regclass
              AND pg_get_expr(polqual, polrelid) ~ '\mtree_nodes\M'));
