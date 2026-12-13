-- ROLLBACK: re-create each of the seven functions as it was before this migration
--           (pg_get_functiondef on a replay up to 20261206000200). The bodies below differ
--           from those only by the guard block, the plpgsql wrapper on the three sql-language
--           readers, and SET search_path on import_los_members(jsonb). The REVOKEs of
--           20260707120200 and 20260707120400 are untouched.
-- ============================================================
-- [2612-DEV-1032] Guard seven SECURITY DEFINER functions that relied on REVOKE alone
--
-- #479 revoked EXECUTE on these from anon/authenticated, but Supabase re-grants
-- EXECUTE after migrations (GOTCHAS, "Trusted RPC + service role"); DEV's advisor
-- showed them anon-executable again on 13.12. The in-body check is the only gate.
-- Every app caller uses the service role; upsert_tree_node is also reached from
-- approve_member_verification and rebuild_tree_paths, whose callers are service
-- role or admin, hence "AND NOT is_admin()". vault_read_secrets has no caller and
-- takes the service role only. The two sql-language readers become plpgsql so they
-- can raise. Bodies are otherwise unchanged (taken from a replay of main).
-- ============================================================

CREATE OR REPLACE FUNCTION public.import_los_members(p_rows jsonb, p_imported_by uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_inserted  integer;
  v_snapshot  jsonb;
  v_import_id uuid := gen_random_uuid();
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;
  SELECT jsonb_agg(row_to_json(lm)::jsonb)
    INTO v_snapshot
    FROM public.los_members lm;
  v_snapshot := COALESCE(v_snapshot, '[]'::jsonb);

  INSERT INTO public.los_members (
    abo_number, sponsor_abo_number, abo_level, country, name,
    entry_date, phone, email, address, renewal_date,
    gpv, ppv, bonus_percent, gbv, customer_pv, ruby_pv,
    customers, points_to_next_level, qualified_legs, group_size,
    personal_order_count, group_orders_count, sponsoring,
    annual_ppv, last_updated_by_abo, last_synced_at
  )
  SELECT
    r.abo_number,
    nullif(r.sponsor_abo_number, ''),
    r.abo_level,
    r.country,
    r.name,
    CASE
      WHEN nullif(r.entry_date, '') IS NULL THEN NULL
      WHEN r.entry_date ~ '^\d{4}-\d{2}-\d{2}$' THEN r.entry_date::date
      ELSE NULL
    END,
    r.phone,
    r.email,
    r.address,
    CASE
      WHEN nullif(r.renewal_date, '') IS NULL THEN NULL
      WHEN r.renewal_date ~ '^\d{4}-\d{2}-\d{2}$' THEN r.renewal_date::date
      ELSE NULL
    END,
    COALESCE(nullif(r.gpv,                  '')::numeric, 0),
    COALESCE(nullif(r.ppv,                  '')::numeric, 0),
    COALESCE(nullif(r.bonus_percent,         '')::numeric, 0),
    COALESCE(nullif(r.gbv,                  '')::numeric, 0),
    COALESCE(nullif(r.customer_pv,           '')::numeric, 0),
    COALESCE(nullif(r.ruby_pv,              '')::numeric, 0),
    COALESCE(nullif(r.customers,             '')::integer, 0),
    COALESCE(nullif(r.points_to_next_level,  '')::numeric, 0),
    COALESCE(nullif(r.qualified_legs,        '')::integer, 0),
    COALESCE(nullif(r.group_size,            '')::integer, 0),
    COALESCE(nullif(r.personal_order_count,  '')::integer, 0),
    COALESCE(nullif(r.group_orders_count,    '')::integer, 0),
    COALESCE(nullif(r.sponsoring,            '')::integer, 0),
    COALESCE(nullif(r.annual_ppv,            '')::numeric, 0),
    nullif(r.updated_by_abo, ''),
    now()
  FROM jsonb_to_recordset(p_rows) AS r(
    abo_number            text,
    sponsor_abo_number    text,
    abo_level             text,
    country               text,
    name                  text,
    entry_date            text,
    phone                 text,
    email                 text,
    address               text,
    renewal_date          text,
    gpv                   text,
    ppv                   text,
    bonus_percent          text,
    gbv                   text,
    customer_pv            text,
    ruby_pv               text,
    customers             text,
    points_to_next_level   text,
    qualified_legs        text,
    group_size            text,
    personal_order_count   text,
    group_orders_count     text,
    sponsoring            text,
    annual_ppv            text,
    updated_by_abo        text
  )
  WHERE nullif(r.abo_number, '') IS NOT NULL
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
    -- Preserve prior owner when this import doesn't specify one (manual imports).
    last_updated_by_abo  = COALESCE(excluded.last_updated_by_abo, public.los_members.last_updated_by_abo),
    last_synced_at       = now();

  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  PERFORM public.rebuild_tree_paths();

  INSERT INTO public.los_imports (id, imported_by, status, row_count, removed_count, snapshot)
  VALUES (v_import_id, p_imported_by, 'complete', v_inserted, 0, v_snapshot);

  RETURN jsonb_build_object(
    'inserted',  v_inserted,
    'import_id', v_import_id,
    'errors',    '[]'::jsonb
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.import_los_members(rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r              jsonb;
  v_inserted     integer := 0;
  v_errors       jsonb   := '[]'::jsonb;
  v_entry_date   date;
  v_renewal_date date;
begin
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;
  for r in select * from jsonb_array_elements(rows)
  loop
    begin
      v_entry_date := case
        when nullif(r->>'entry_date', '') is null then null
        when r->>'entry_date' ~ '^\d{4}-\d{2}-\d{2}$' then (r->>'entry_date')::date
        else null
      end;
      v_renewal_date := case
        when nullif(r->>'renewal_date', '') is null then null
        when r->>'renewal_date' ~ '^\d{4}-\d{2}-\d{2}$' then (r->>'renewal_date')::date
        else null
      end;
      insert into public.los_members (
        abo_number, sponsor_abo_number, abo_level, country, name,
        entry_date, phone, email, address, renewal_date,
        gpv, ppv, bonus_percent, gbv, customer_pv, ruby_pv,
        customers, points_to_next_level, qualified_legs, group_size,
        personal_order_count, group_orders_count, sponsoring,
        annual_ppv, last_synced_at
      ) values (
        r->>'abo_number', nullif(r->>'sponsor_abo_number', ''), r->>'abo_level',
        r->>'country', r->>'name', v_entry_date, r->>'phone', r->>'email',
        r->>'address', v_renewal_date,
        coalesce(nullif(r->>'gpv','')::numeric,0),
        coalesce(nullif(r->>'ppv','')::numeric,0),
        coalesce(nullif(r->>'bonus_percent','')::numeric,0),
        coalesce(nullif(r->>'gbv','')::numeric,0),
        coalesce(nullif(r->>'customer_pv','')::numeric,0),
        coalesce(nullif(r->>'ruby_pv','')::numeric,0),
        coalesce(nullif(r->>'customers','')::integer,0),
        coalesce(nullif(r->>'points_to_next_level','')::numeric,0),
        coalesce(nullif(r->>'qualified_legs','')::integer,0),
        coalesce(nullif(r->>'group_size','')::integer,0),
        coalesce(nullif(r->>'personal_order_count','')::integer,0),
        coalesce(nullif(r->>'group_orders_count','')::integer,0),
        coalesce(nullif(r->>'sponsoring','')::integer,0),
        coalesce(nullif(r->>'annual_ppv','')::numeric,0),
        now()
      )
      on conflict (abo_number) do update set
        sponsor_abo_number=excluded.sponsor_abo_number,abo_level=excluded.abo_level,
        country=excluded.country,name=excluded.name,entry_date=excluded.entry_date,
        phone=excluded.phone,email=excluded.email,address=excluded.address,
        renewal_date=excluded.renewal_date,gpv=excluded.gpv,ppv=excluded.ppv,
        bonus_percent=excluded.bonus_percent,gbv=excluded.gbv,
        customer_pv=excluded.customer_pv,ruby_pv=excluded.ruby_pv,
        customers=excluded.customers,points_to_next_level=excluded.points_to_next_level,
        qualified_legs=excluded.qualified_legs,group_size=excluded.group_size,
        personal_order_count=excluded.personal_order_count,
        group_orders_count=excluded.group_orders_count,
        sponsoring=excluded.sponsoring,annual_ppv=excluded.annual_ppv,
        last_synced_at=now();
      v_inserted := v_inserted + 1;
    exception when others then
      v_errors := v_errors || jsonb_build_object('abo_number',r->>'abo_number','error',sqlerrm);
    end;
  end loop;
  return jsonb_build_object('inserted',v_inserted,'errors',v_errors);
end;
$function$;

CREATE OR REPLACE FUNCTION public.upsert_tree_node(p_profile_id uuid, p_abo_number text DEFAULT NULL::text, p_sponsor_abo_number text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_label       text;
  v_sponsor_id  uuid;
  v_parent_path ltree;
  v_new_path    ltree;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;
  -- Derive a valid ltree label from abo_number or use a uuid-based placeholder
  IF p_abo_number IS NOT NULL THEN
    v_label := regexp_replace(p_abo_number, '[^a-zA-Z0-9]', '_', 'g');
  ELSE
    v_label := 'p_' || replace(p_profile_id::text, '-', '_');
  END IF;

  -- Resolve sponsor profile_id from sponsor ABO
  IF p_sponsor_abo_number IS NOT NULL THEN
    SELECT id INTO v_sponsor_id
    FROM public.profiles
    WHERE abo_number = p_sponsor_abo_number
    LIMIT 1;
  END IF;

  -- Build path: sponsor path + this node's label, or root
  IF v_sponsor_id IS NOT NULL THEN
    SELECT path INTO v_parent_path
    FROM public.tree_nodes
    WHERE profile_id = v_sponsor_id;
  END IF;

  IF v_parent_path IS NOT NULL THEN
    v_new_path := v_parent_path || v_label::ltree;
  ELSE
    v_new_path := v_label::ltree;
  END IF;

  INSERT INTO public.tree_nodes(profile_id, path)
  VALUES (p_profile_id, v_new_path)
  ON CONFLICT (profile_id) DO UPDATE
    SET path = EXCLUDED.path;

  -- NOTE: rebuild_tree_paths() call intentionally removed.
  -- It created mutual recursion with upsert_tree_node (O(n²)).
  -- Path is computed correctly above without a full rebuild.
END;
$function$;

CREATE OR REPLACE FUNCTION public.pin_social_post(p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;
  UPDATE social_posts SET is_pinned = false WHERE is_pinned = true AND id != p_id;
  UPDATE social_posts SET is_pinned = true WHERE id = p_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_los_members_with_profiles()
 RETURNS TABLE(abo_number text, sponsor_abo_number text, abo_level text, name text, country text, gpv numeric, ppv numeric, bonus_percent numeric, group_size integer, qualified_legs integer, annual_ppv numeric, renewal_date date, last_synced_at timestamp with time zone, last_updated_by_abo text, profile_id uuid, first_name text, last_name text, role text, depth integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;
  RETURN QUERY
  SELECT m.abo_number, m.sponsor_abo_number, m.abo_level, m.name, m.country,
    m.gpv, m.ppv, m.bonus_percent, m.group_size, m.qualified_legs,
    m.annual_ppv, m.renewal_date, m.last_synced_at, m.last_updated_by_abo,
    p.id, p.first_name, p.last_name, p.role::text, t.depth
  FROM public.los_members m
  LEFT JOIN public.profiles p ON p.abo_number = m.abo_number
  LEFT JOIN public.tree_nodes t ON t.profile_id = p.id
  ORDER BY m.abo_level::integer, m.abo_number;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_trip_team_attendees(p_trip_id uuid, p_viewer_profile uuid)
 RETURNS TABLE(profile_id uuid, first_name text, last_name text, role text, abo_number text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;
  RETURN QUERY
  SELECT pr.id, pr.first_name, pr.last_name, pr.role::text, pr.abo_number
  FROM profiles pr
  JOIN tree_nodes tn ON tn.profile_id = pr.id
  WHERE tn.path <@ (SELECT path FROM tree_nodes WHERE profile_id = p_viewer_profile LIMIT 1)
    AND pr.id != p_viewer_profile
    AND pr.id IN (
      SELECT profile_id FROM trip_registrations
      WHERE trip_id = p_trip_id AND status = 'approved' AND cancelled_at IS NULL
    )
  ORDER BY pr.first_name, pr.last_name;
END;
$function$;

CREATE OR REPLACE FUNCTION public.vault_read_secrets()
 RETURNS TABLE(name text, secret text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;
  RETURN QUERY
  SELECT name, decrypted_secret AS secret
  FROM vault.decrypted_secrets
  WHERE name IN ('google_service_account', 'google_calendar_id', 'sync_secret');
END;
$function$;
