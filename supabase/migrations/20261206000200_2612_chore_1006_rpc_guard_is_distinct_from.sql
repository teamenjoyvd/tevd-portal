-- 2612-DEV-1006: the last twelve SECURITY DEFINER guards written as
-- `auth.role() <> 'service_role'`. With no JWT claims auth.role() is NULL,
-- `NULL <> 'service_role'` is NULL, and IF treats NULL as false: the guard did
-- not fire (GOTCHAS "Trusted RPC + service role", #764). Each function below is
-- its live definition (pg_get_functiondef after a full replay), with only
-- `<>` changed to IS DISTINCT FROM. Every caller is the service-role client,
-- so nothing legitimate runs without a role. supabase/tests/rpc-guards.sql
-- keeps the pattern out.

CREATE OR REPLACE FUNCTION public.promote_to_primary(p_current_primary_id uuid, p_current_secondary_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  -- Internal auth check: must be service_role (called from API route) or admin
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  -- Validate: secondary must point to the given primary
  IF NOT EXISTS (
    SELECT 1 FROM profiles
    WHERE id = p_current_secondary_id
      AND primary_profile_id = p_current_primary_id
  ) THEN
    RAISE EXCEPTION 'Profile % is not a secondary of %',
      p_current_secondary_id, p_current_primary_id;
  END IF;

  -- Step 1: Transfer the tree_nodes row to the new primary (current secondary)
  UPDATE tree_nodes
  SET profile_id = p_current_secondary_id
  WHERE profile_id = p_current_primary_id;

  -- Step 2: Rebuild all tree paths to reflect the profile_id change
  PERFORM rebuild_tree_paths();

  -- Step 3: Old primary becomes secondary (points to new primary)
  UPDATE profiles
  SET primary_profile_id = p_current_secondary_id
  WHERE id = p_current_primary_id;

  -- Step 4: New primary loses its secondary link (becomes primary)
  UPDATE profiles
  SET primary_profile_id = NULL
  WHERE id = p_current_secondary_id;
END;
$function$

;

CREATE OR REPLACE FUNCTION public.submit_payment_group(p_payer uuid, p_payload jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_group_id     uuid := gen_random_uuid();
  v_rows         jsonb;
  v_resolved     jsonb;
  v_count        integer;
  v_distinct     integer;
  v_bad_kind     integer;
  v_bad_amounts  integer;
  v_bad_guest    integer;
  v_unowned      integer;
  v_unresolved   integer;
  v_total_cents  bigint;
  v_sum_cents    bigint;
  v_bad          uuid;
BEGIN
  -- GOTCHAS row 34: SECURITY DEFINER bypasses RLS and this is a cross-user write.
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  IF p_payer IS NULL THEN
    RAISE EXCEPTION 'payer is required' USING ERRCODE = 'P0001';
  END IF;

  v_rows := p_payload -> 'beneficiaries';
  IF v_rows IS NULL OR jsonb_typeof(v_rows) <> 'array' THEN
    RAISE EXCEPTION 'beneficiaries must be an array' USING ERRCODE = 'P0001';
  END IF;

  v_count := jsonb_array_length(v_rows);
  IF v_count < 1 OR v_count > 20 THEN
    RAISE EXCEPTION 'beneficiaries must hold between 1 and 20 entries (got %)', v_count
      USING ERRCODE = 'P0001';
  END IF;

  -- Exactly one of trip_id / payable_item_id, same rule as the legacy route.
  IF ((p_payload ->> 'trip_id') IS NULL) = ((p_payload ->> 'payable_item_id') IS NULL) THEN
    RAISE EXCEPTION 'exactly one of trip_id or payable_item_id is required'
      USING ERRCODE = 'P0001';
  END IF;

  -- Shape, positivity, guest-name sanity and the cent sum in one pass.
  -- jsonb_array_elements is re-expanded rather than staged in a TEMP TABLE: a
  -- temp table inside a SECURITY DEFINER function outlives an exception until
  -- commit and poisons the plan cache on the next call in the same session.
  SELECT count(*)::integer,
         count(*) FILTER (WHERE r.n_kinds <> 1)::integer,
         count(*) FILTER (WHERE r.amount_cents IS NULL OR r.amount_cents <= 0)::integer,
         count(*) FILTER (
           WHERE r.guest IS NOT NULL
             AND (r.guest ->> 'name' IS NULL
                  OR btrim(r.guest ->> 'name') = ''
                  OR char_length(btrim(r.guest ->> 'name')) > 120)
         )::integer,
         sum(r.amount_cents)
    INTO v_count, v_bad_kind, v_bad_amounts, v_bad_guest, v_sum_cents
  FROM (
    SELECT (e ->> 'amount_cents')::bigint AS amount_cents,
           CASE WHEN jsonb_typeof(e -> 'guest') = 'object' THEN e -> 'guest' END AS guest,
           -- coalesce, not a bare comparison: jsonb_typeof(NULL) is NULL when the
           -- key is absent, and one NULL term makes the whole sum NULL, which
           -- `<> 1` then answers NULL — so a two-kind entry passed this check
           -- unnoticed until the G8 probe caught it on DEV.
           ((e ->> 'profile_id') IS NOT NULL)::int
           + ((e ->> 'guest_id') IS NOT NULL)::int
           + (coalesce(jsonb_typeof(e -> 'guest'), '') = 'object')::int AS n_kinds
    FROM jsonb_array_elements(v_rows) AS e
  ) r;

  IF v_bad_kind > 0 THEN
    RAISE EXCEPTION 'every beneficiary needs exactly one of profile_id, guest_id or guest'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_bad_amounts > 0 THEN
    RAISE EXCEPTION 'every beneficiary amount must be a positive integer number of cents'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_bad_guest > 0 THEN
    RAISE EXCEPTION 'a guest needs a name of 1 to 120 characters' USING ERRCODE = 'P0001';
  END IF;

  v_total_cents := (p_payload ->> 'total_cents')::bigint;
  IF v_total_cents IS NULL OR v_total_cents <= 0 THEN
    RAISE EXCEPTION 'total_cents must be a positive integer' USING ERRCODE = 'P0001';
  END IF;

  -- 100_000_000 cents = 1,000,000.00, the same ceiling MAX_TOTAL_CENTS enforces
  -- in lib/payments/split.ts and app/api/payments/route.ts. Asserted here too
  -- because this is the only layer a hand-crafted request cannot skip.
  IF v_total_cents > 100000000 THEN
    RAISE EXCEPTION 'total_cents exceeds the 100000000 cent ceiling (got %)', v_total_cents
      USING ERRCODE = 'P0001';
  END IF;

  IF v_sum_cents <> v_total_cents THEN
    RAISE EXCEPTION 'beneficiary amounts sum to % cents but the total is % cents',
      v_sum_cents, v_total_cents
      USING ERRCODE = 'P0001';
  END IF;

  -- A guest_id must belong to THIS payer. Guests are private to their owner:
  -- naming someone else's guest is both a write into their address book and a
  -- probe of it.
  SELECT count(*)::integer INTO v_unowned
  FROM (
    SELECT (e ->> 'guest_id')::uuid AS guest_id
    FROM jsonb_array_elements(v_rows) AS e
    WHERE (e ->> 'guest_id') IS NOT NULL
  ) r
  WHERE NOT EXISTS (
    SELECT 1 FROM public.payment_guests pg
    WHERE pg.id = r.guest_id AND pg.owner_profile_id = p_payer
  );

  IF v_unowned > 0 THEN
    RAISE EXCEPTION 'one or more guests are not yours' USING ERRCODE = 'P0001';
  END IF;

  -- The real boundary for profile beneficiaries. Re-checked here, inside the
  -- transaction, because the route runs under the service client with RLS
  -- bypassed. Guests need no such check: they are the payer's own records and
  -- their money lands on the payer's own ledger by CHECK constraint.
  SELECT r.beneficiary_id INTO v_bad
  FROM (
    SELECT (e ->> 'profile_id')::uuid AS beneficiary_id
    FROM jsonb_array_elements(v_rows) AS e
    WHERE (e ->> 'profile_id') IS NOT NULL
  ) r
  WHERE NOT public.can_pay_for(p_payer, r.beneficiary_id)
  LIMIT 1;

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'profile % is not payable by %', v_bad, p_payer
      USING ERRCODE = 'P0001';
  END IF;

  -- Create the inline guests. ON CONFLICT DO NOTHING is what makes a
  -- double-submitted form idempotent, and it also absorbs two entries in the
  -- same array that normalize to the same person (the distinctness check below
  -- then rejects that array, rather than silently paying one of them twice).
  INSERT INTO public.payment_guests (owner_profile_id, name, email)
  SELECT p_payer,
         btrim(e -> 'guest' ->> 'name'),
         nullif(btrim(e -> 'guest' ->> 'email'), '')
  FROM jsonb_array_elements(v_rows) AS e
  WHERE jsonb_typeof(e -> 'guest') = 'object'
  ON CONFLICT (owner_profile_id, lower(btrim(name)), lower(coalesce(email, ''))) DO NOTHING;

  -- Collapse all three entry shapes into one resolved shape:
  -- { profile_id, guest_id, amount_cents } with exactly one id non-null.
  SELECT jsonb_agg(
           jsonb_build_object(
             'profile_id',   r.profile_id,
             'guest_id',     r.guest_id,
             'amount_cents', r.amount_cents
           )
           ORDER BY r.ord
         )
    INTO v_resolved
  FROM (
    SELECT e.ord,
           (e.entry ->> 'profile_id')::uuid   AS profile_id,
           (e.entry ->> 'amount_cents')::bigint AS amount_cents,
           CASE
             WHEN (e.entry ->> 'guest_id') IS NOT NULL THEN (e.entry ->> 'guest_id')::uuid
             WHEN jsonb_typeof(e.entry -> 'guest') = 'object' THEN (
               SELECT pg.id FROM public.payment_guests pg
               WHERE pg.owner_profile_id = p_payer
                 AND lower(btrim(pg.name)) = lower(btrim(e.entry -> 'guest' ->> 'name'))
                 AND lower(coalesce(pg.email, ''))
                     = lower(coalesce(nullif(btrim(e.entry -> 'guest' ->> 'email'), ''), ''))
             )
           END AS guest_id
    FROM jsonb_array_elements(v_rows) WITH ORDINALITY AS e(entry, ord)
  ) r;

  -- A lookup that came back empty would mean the row we just inserted is not
  -- findable by its own identity expression — i.e. the ON CONFLICT target and
  -- this predicate have drifted apart. Fail loudly rather than insert a payment
  -- with a NULL beneficiary on the payer's own ledger.
  SELECT count(*)::integer INTO v_unresolved
  FROM jsonb_array_elements(v_resolved) AS e
  WHERE (e ->> 'profile_id') IS NULL AND (e ->> 'guest_id') IS NULL;

  IF v_unresolved > 0 THEN
    RAISE EXCEPTION 'could not resolve % guest entries' , v_unresolved USING ERRCODE = 'P0001';
  END IF;

  -- Uniqueness is asserted AFTER resolution, so { guest_id } and an inline
  -- { guest } naming the same person collide as they should.
  SELECT count(*)::integer,
         count(DISTINCT coalesce('p:' || (e ->> 'profile_id'), 'g:' || (e ->> 'guest_id')))::integer
    INTO v_count, v_distinct
  FROM jsonb_array_elements(v_resolved) AS e;

  IF v_distinct <> v_count THEN
    RAISE EXCEPTION 'a beneficiary may appear only once per group' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.payments (
    profile_id, paid_by_profile_id, beneficiary_guest_id, payment_group_id,
    trip_id, payable_item_id,
    amount, currency, transaction_date,
    payment_method, proof_url, note,
    member_status, admin_status
  )
  SELECT
         -- A guest has no ledger: their row sits on the payer's, which is also
         -- what payments_guest_ledger_check requires.
         coalesce((e ->> 'profile_id')::uuid, p_payer),
         p_payer,
         (e ->> 'guest_id')::uuid,
         v_group_id,
         (p_payload ->> 'trip_id')::uuid,
         (p_payload ->> 'payable_item_id')::uuid,
         (e ->> 'amount_cents')::bigint::numeric / 100,
         COALESCE(p_payload ->> 'currency', 'EUR'),
         (p_payload ->> 'transaction_date')::date,
         p_payload ->> 'payment_method',
         p_payload ->> 'proof_url',
         p_payload ->> 'note',
         'approved',
         'pending'
  FROM jsonb_array_elements(v_resolved) AS e;

  RETURN v_group_id;
END;
$function$

;

CREATE OR REPLACE FUNCTION public.purge_absent_los_members(p_keep_abos text[], p_imported_by uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_removed   integer := 0;
  v_snapshot  jsonb;
  v_import_id uuid    := gen_random_uuid();
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  IF p_keep_abos IS NULL THEN
    RAISE EXCEPTION 'p_keep_abos cannot be NULL';
  END IF;

  -- Strip embedded NULLs: `x != ALL(array)` evaluates to NULL (not TRUE) for
  -- any row that doesn't exactly match a non-null element once the array
  -- contains a NULL, which would silently turn the DELETE below into a no-op.
  p_keep_abos := array_remove(p_keep_abos, NULL);

  -- Snapshot current state before deletion
  SELECT jsonb_agg(row_to_json(lm)::jsonb)
    INTO v_snapshot
    FROM public.los_members lm;
  v_snapshot := COALESCE(v_snapshot, '[]'::jsonb);

  -- Delete everything not in the keep set
  DELETE FROM public.los_members
  WHERE abo_number != ALL(p_keep_abos);
  GET DIAGNOSTICS v_removed = ROW_COUNT;

  -- Rebuild tree paths
  PERFORM public.rebuild_tree_paths();

  -- Record purge (rollback_los_import accepts any status != 'rolled_back')
  INSERT INTO public.los_imports (id, imported_by, status, row_count, removed_count, snapshot)
  VALUES (v_import_id, p_imported_by, 'purge', 0, v_removed, v_snapshot);

  RETURN jsonb_build_object(
    'removed',   v_removed,
    'import_id', v_import_id
  );
END;
$function$

;

CREATE OR REPLACE FUNCTION public.patch_member_role(p_profile_id uuid, p_new_role user_role, p_changed_by text, p_note text DEFAULT NULL::text)
 RETURNS SETOF profiles
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_old_role user_role;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  -- Fetch current role inside the transaction; lock the row so concurrent
  -- role changes on the same profile serialize instead of interleaving
  -- their audit rows.
  SELECT role INTO v_old_role
  FROM profiles
  WHERE id = p_profile_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'profile not found: %', p_profile_id;
  END IF;

  -- Update the role
  UPDATE profiles
  SET role = p_new_role
  WHERE id = p_profile_id;

  -- Insert audit row (same transaction — rolls back if either fails)
  INSERT INTO role_change_audit (profile_id, changed_by, old_role, new_role, note)
  VALUES (p_profile_id, p_changed_by, v_old_role, p_new_role, p_note);

  -- Return the updated profile row
  RETURN QUERY
  SELECT * FROM profiles WHERE id = p_profile_id;
END;
$function$

;

CREATE OR REPLACE FUNCTION public.reject_los_submission(p_id uuid, p_note text DEFAULT NULL::text, p_resolved_by uuid DEFAULT NULL::uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_req public.los_submission_requests%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  SELECT * INTO v_req
  FROM public.los_submission_requests
  WHERE id = p_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'submission % not found', p_id;
  END IF;

  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'submission % is not pending (status=%)', p_id, v_req.status;
  END IF;

  UPDATE public.los_submission_requests
  SET status      = 'rejected',
      resolved_at = now(),
      resolved_by = p_resolved_by,
      admin_note  = p_note
  WHERE id = p_id;
END;
$function$

;

CREATE OR REPLACE FUNCTION public.claim_los_submissions(p_ids uuid[], p_resolved_by uuid DEFAULT NULL::uuid)
 RETURNS TABLE(id uuid, root_abo_number text, created_at timestamp with time zone, rows jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  RETURN QUERY
  UPDATE public.los_submission_requests s
  SET status      = 'approved',
      resolved_at = now(),
      resolved_by = p_resolved_by
  WHERE s.id = ANY(p_ids)
    AND s.status = 'pending'
  RETURNING s.id, s.root_abo_number, s.created_at, s.rows;
END;
$function$

;

CREATE OR REPLACE FUNCTION public.withdraw_payment_group(p_group_id uuid, p_payer uuid)
 RETURNS TABLE(deleted integer, proof_url text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  RETURN QUERY
  WITH gone AS (
    DELETE FROM public.payments pay
    WHERE pay.payment_group_id = p_group_id
      AND pay.paid_by_profile_id = p_payer
      AND pay.admin_status = 'pending'
    RETURNING pay.proof_url AS url
  )
  SELECT count(*)::integer, max(g.url) FROM gone g;
END;
$function$

;

CREATE OR REPLACE FUNCTION public.approve_member_verification(p_request_id uuid, p_admin_note text DEFAULT NULL::text)
 RETURNS TABLE(profile_id uuid, abo_number text, upline_abo_number text, role text, tree_path text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_req        public.abo_verification_requests%ROWTYPE;
  v_los_sponsor text;
BEGIN
  -- Authorization: service_role (Path C) or admin users (Path B)
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  -- Lock the request row for the duration of the transaction
  SELECT * INTO v_req
  FROM public.abo_verification_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'verification request % not found', p_request_id;
  END IF;

  -- Guard: secondary profiles cannot receive standalone verification
  IF EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = v_req.profile_id
      AND primary_profile_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'secondary profile % cannot receive standalone verification', v_req.profile_id
      USING ERRCODE = 'P0001';
  END IF;

  -- Idempotency guard: re-running on an already-approved request
  IF v_req.status = 'approved' THEN
    RAISE EXCEPTION 'request % is already approved', p_request_id
      USING ERRCODE = '23505';
  END IF;

  -- Guard: standard path must have a non-null claimed_abo
  IF v_req.request_type = 'standard' AND v_req.claimed_abo IS NULL THEN
    RAISE EXCEPTION 'standard verification request % has null claimed_abo — cannot approve', p_request_id;
  END IF;

  IF v_req.request_type = 'standard' THEN
    SELECT los_members.sponsor_abo_number INTO v_los_sponsor
    FROM public.los_members
    WHERE los_members.abo_number = v_req.claimed_abo;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'ABO % not found in los_members — re-import LOS before approving', v_req.claimed_abo;
    END IF;

    IF v_los_sponsor IS DISTINCT FROM v_req.claimed_upline_abo THEN
      RAISE EXCEPTION 'ABO % sponsor in LOS is % but request claims % — data mismatch',
        v_req.claimed_abo, v_los_sponsor, v_req.claimed_upline_abo;
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.profiles
      WHERE profiles.abo_number = v_req.claimed_abo
        AND profiles.id <> v_req.profile_id
    ) THEN
      RAISE EXCEPTION 'ABO % is already claimed by another profile', v_req.claimed_abo;
    END IF;
  END IF;

  IF v_req.request_type = 'manual' THEN
    UPDATE public.profiles
    SET role              = 'member',
        upline_abo_number = v_req.claimed_upline_abo
    WHERE id = v_req.profile_id;
  ELSE
    UPDATE public.profiles
    SET role              = 'member',
        abo_number        = v_req.claimed_abo,
        upline_abo_number = v_req.claimed_upline_abo
    WHERE id = v_req.profile_id;
  END IF;

  UPDATE public.abo_verification_requests
  SET status      = 'approved',
      resolved_at = now(),
      admin_note  = p_admin_note
  WHERE id = p_request_id;

  PERFORM public.upsert_tree_node(
    p_profile_id         => v_req.profile_id,
    p_abo_number         => v_req.claimed_abo,
    p_sponsor_abo_number => v_req.claimed_upline_abo
  );

  RETURN QUERY
  SELECT p.id,
         p.abo_number,
         p.upline_abo_number,
         p.role::text,
         t.path::text
  FROM public.profiles p
  LEFT JOIN public.tree_nodes t ON t.profile_id = p.id
  WHERE p.id = v_req.profile_id;

EXCEPTION
  WHEN OTHERS THEN
    RAISE;
END;
$function$

;

CREATE OR REPLACE FUNCTION public.dissolve_partnership(p_profile_id uuid, p_changed_by text)
 RETURNS TABLE(clerk_id text, old_role user_role)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_clerk_id   text;
  v_old_role   user_role;
BEGIN
  -- Internal auth check: Pattern A helpers return false/null under service_role
  -- with no JWT, so we must test auth.role() first.
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  -- Fetch current state and validate the profile is actually a secondary.
  SELECT p.clerk_id, p.role
  INTO   v_clerk_id, v_old_role
  FROM   profiles p
  WHERE  p.id = p_profile_id
    AND  p.primary_profile_id IS NOT NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile not found or is not a secondary account';
  END IF;

  -- Atomically clear partnership fields and demote to guest.
  UPDATE profiles
  SET    primary_profile_id = NULL,
         abo_number         = NULL,
         role               = 'guest'
  WHERE  id = p_profile_id;

  -- Audit trail — use the caller-supplied Clerk ID.
  INSERT INTO role_change_audit (profile_id, changed_by, old_role, new_role, note)
  VALUES (
    p_profile_id,
    p_changed_by,
    v_old_role,
    'guest',
    'Partnership dissolved by admin'
  );

  RETURN QUERY SELECT v_clerk_id, v_old_role;
END;
$function$

;

CREATE OR REPLACE FUNCTION public.rollback_los_import(p_import_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_snapshot      jsonb;
  v_restored      integer := 0;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  -- ── Fetch snapshot ─────────────────────────────────────────────────────────
  SELECT snapshot INTO v_snapshot
  FROM public.los_imports
  WHERE id = p_import_id AND status != 'rolled_back';

  IF v_snapshot IS NULL THEN
    RAISE EXCEPTION 'Import % not found or already rolled back', p_import_id;
  END IF;

  -- ── Truncate and restore from snapshot ────────────────────────────────────
  -- Delete any ABO not in snapshot first, then bulk-upsert snapshot rows
  DELETE FROM public.los_members lm
  WHERE NOT EXISTS (
    SELECT 1
    FROM jsonb_array_elements(v_snapshot) AS elem
    WHERE elem->>'abo_number' = lm.abo_number
  );

  INSERT INTO public.los_members (
    abo_number, sponsor_abo_number, abo_level, country, name,
    entry_date, phone, email, address, renewal_date,
    gpv, ppv, bonus_percent, gbv, customer_pv, ruby_pv,
    customers, points_to_next_level, qualified_legs, group_size,
    personal_order_count, group_orders_count, sponsoring,
    annual_ppv, last_synced_at
  )
  SELECT
    elem->>'abo_number',
    nullif(elem->>'sponsor_abo_number', ''),
    elem->>'abo_level',
    elem->>'country',
    elem->>'name',
    CASE
      WHEN nullif(elem->>'entry_date', '') IS NULL THEN NULL
      WHEN elem->>'entry_date' ~ '^\d{4}-\d{2}-\d{2}$' THEN (elem->>'entry_date')::date
      ELSE NULL
    END,
    elem->>'phone',
    elem->>'email',
    elem->>'address',
    CASE
      WHEN nullif(elem->>'renewal_date', '') IS NULL THEN NULL
      WHEN elem->>'renewal_date' ~ '^\d{4}-\d{2}-\d{2}$' THEN (elem->>'renewal_date')::date
      ELSE NULL
    END,
    COALESCE(nullif(elem->>'gpv',                  '')::numeric, 0),
    COALESCE(nullif(elem->>'ppv',                  '')::numeric, 0),
    COALESCE(nullif(elem->>'bonus_percent',         '')::numeric, 0),
    COALESCE(nullif(elem->>'gbv',                  '')::numeric, 0),
    COALESCE(nullif(elem->>'customer_pv',           '')::numeric, 0),
    COALESCE(nullif(elem->>'ruby_pv',              '')::numeric, 0),
    COALESCE(nullif(elem->>'customers',             '')::integer, 0),
    COALESCE(nullif(elem->>'points_to_next_level',  '')::numeric, 0),
    COALESCE(nullif(elem->>'qualified_legs',        '')::integer, 0),
    COALESCE(nullif(elem->>'group_size',            '')::integer, 0),
    COALESCE(nullif(elem->>'personal_order_count',  '')::integer, 0),
    COALESCE(nullif(elem->>'group_orders_count',    '')::integer, 0),
    COALESCE(nullif(elem->>'sponsoring',            '')::integer, 0),
    COALESCE(nullif(elem->>'annual_ppv',            '')::numeric, 0),
    now()
  FROM jsonb_array_elements(v_snapshot) AS elem
  ON CONFLICT (abo_number) DO UPDATE SET
    sponsor_abo_number   = excluded.sponsor_abo_number,
    abo_level            = excluded.abo_level,
    country              = excluded.country,
    name                 = excluded.name,
    entry_date           = excluded.entry_date,
    phone                = excluded.phone,
    email                = excluded.email,
    address              = excluded.address,
    renewal_date         = excluded.renewal_date,
    gpv                  = excluded.gpv,
    ppv                  = excluded.ppv,
    bonus_percent        = excluded.bonus_percent,
    gbv                  = excluded.gbv,
    customer_pv          = excluded.customer_pv,
    ruby_pv              = excluded.ruby_pv,
    customers            = excluded.customers,
    points_to_next_level = excluded.points_to_next_level,
    qualified_legs       = excluded.qualified_legs,
    group_size           = excluded.group_size,
    personal_order_count = excluded.personal_order_count,
    group_orders_count   = excluded.group_orders_count,
    sponsoring           = excluded.sponsoring,
    annual_ppv           = excluded.annual_ppv,
    last_synced_at       = now();

  GET DIAGNOSTICS v_restored = ROW_COUNT;

  -- ── Rebuild tree paths ─────────────────────────────────────────────────────
  PERFORM public.rebuild_tree_paths();

  -- ── Mark import as rolled back ─────────────────────────────────────────────
  UPDATE public.los_imports SET status = 'rolled_back' WHERE id = p_import_id;

  RETURN jsonb_build_object('restored', v_restored, 'import_id', p_import_id);
END;
$function$

;

CREATE OR REPLACE FUNCTION public.approve_los_submissions(p_ids uuid[], p_resolved_by uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_updated integer := 0;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  UPDATE public.los_submission_requests
  SET status      = 'approved',
      resolved_at = now(),
      resolved_by = p_resolved_by
  WHERE id = ANY(p_ids)
    AND status = 'pending';
  GET DIAGNOSTICS v_updated = ROW_COUNT;

  RETURN v_updated;
END;
$function$

;

CREATE OR REPLACE FUNCTION public.release_los_submissions(p_ids uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_released integer := 0;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  UPDATE public.los_submission_requests
  SET status      = 'pending',
      resolved_at = NULL,
      resolved_by = NULL
  WHERE id = ANY(p_ids)
    AND status = 'approved';
  GET DIAGNOSTICS v_released = ROW_COUNT;

  RETURN v_released;
END;
$function$

;

-- ROLLBACK: re-run this file with `auth.role() IS DISTINCT FROM 'service_role'`
-- changed back to `auth.role() <> 'service_role'` in each function. That
-- restores the fail-open guard, so only roll back to undo an unexpected
-- rejection, and fix the caller instead where possible.
