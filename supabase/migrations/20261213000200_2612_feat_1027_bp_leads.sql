-- ROLLBACK:
--   DROP TRIGGER IF EXISTS trg_profiles_mark_lead_member ON public.profiles;
--   DROP FUNCTION IF EXISTS public.fn_mark_lead_member();
--   DROP FUNCTION IF EXISTS public.bp_reassign_lead_owner(uuid, uuid, uuid, text);
--   DROP FUNCTION IF EXISTS public.bp_claim_lead(text, text, text, text, text, uuid);
--   DROP FUNCTION IF EXISTS public.record_bp_link_open(text, text, text, uuid);
--   DROP FUNCTION IF EXISTS private.bp_visitor_hash(text, text);
--   DROP TABLE IF EXISTS public.lead_owner_changes, public.lead_invites, public.leads,
--     public.bp_link_opens, public.member_bp_links;
--   ALTER TABLE public.event_share_links DROP CONSTRAINT event_share_links_share_method_check,
--     ADD CONSTRAINT event_share_links_share_method_check CHECK (share_method IN ('native', 'clipboard', 'qr'));
--   (only once no row has share_method 'bp')
-- ============================================================
-- [2612-DEV-1027] Leads, personal /bp links and first-member-wins attribution (ADR-024)
--
-- * member_bp_links: one permanent code per member, /bp?s=<code>.
-- * bp_link_opens: a member link opened on /bp, by the page's beacon, keyed by
--   the same daily visitor hash as share_link_visits (2612-DEV-921): no cookie
--   before registration. It is how "the same device's steps that day" are found.
-- * leads: one row per person, keyed by normalised email. Members are not
--   leads. owner_profile_id is set once, by the first member link the portal
--   can tie to the person, and never changed except by an admin (audited in
--   lead_owner_changes). lead_invites keeps every member who invited them.
-- * event_share_links.share_method gains 'bp': the owner's link for one Monday,
--   made at registration, so the existing registered/attended emails and My
--   invites work unchanged.
-- Everything is service role only; members read their own leads and links, admins all.
-- ============================================================

ALTER TABLE public.event_share_links DROP CONSTRAINT event_share_links_share_method_check;
ALTER TABLE public.event_share_links ADD CONSTRAINT event_share_links_share_method_check
  CHECK (share_method IN ('native', 'clipboard', 'qr', 'bp'));

CREATE TABLE public.member_bp_links (
  profile_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  code       text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9]{8}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.member_bp_links ENABLE ROW LEVEL SECURITY;
CREATE POLICY member_bp_links_select ON public.member_bp_links FOR SELECT TO authenticated
  USING (is_admin() OR profile_id = get_my_profile_id());

CREATE TABLE public.bp_link_opens (
  link_profile_id uuid        NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  visit_day       date        NOT NULL,
  visitor_hash    text        NOT NULL,
  opens           integer     NOT NULL DEFAULT 1 CHECK (opens > 0),
  first_seen      timestamptz NOT NULL DEFAULT now(),
  last_seen       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (link_profile_id, visit_day, visitor_hash)
);
CREATE INDEX bp_link_opens_visitor ON public.bp_link_opens (visit_day, visitor_hash, first_seen);
ALTER TABLE public.bp_link_opens ENABLE ROW LEVEL SECURITY;
CREATE POLICY bp_link_opens_select ON public.bp_link_opens FOR SELECT TO authenticated
  USING (is_admin() OR link_profile_id = get_my_profile_id());

CREATE TABLE public.leads (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email             text NOT NULL UNIQUE CHECK (email = lower(btrim(email)) AND email <> ''),
  name              text,
  owner_profile_id  uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  first_source      text NOT NULL CHECK (first_source IN ('member_link', 'direct')),
  first_seen_at     timestamptz NOT NULL DEFAULT now(),
  last_seen_at      timestamptz NOT NULL DEFAULT now(),
  member_profile_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX leads_owner ON public.leads (owner_profile_id);
ALTER TABLE public.leads ENABLE ROW LEVEL SECURITY;
CREATE POLICY leads_select ON public.leads FOR SELECT TO authenticated
  USING (is_admin() OR owner_profile_id = get_my_profile_id());

CREATE TABLE public.lead_invites (
  lead_id    uuid NOT NULL REFERENCES public.leads(id) ON DELETE CASCADE,
  profile_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  first_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (lead_id, profile_id)
);
ALTER TABLE public.lead_invites ENABLE ROW LEVEL SECURITY;
CREATE POLICY lead_invites_select ON public.lead_invites FOR SELECT TO authenticated USING (is_admin());

CREATE TABLE public.lead_owner_changes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id    uuid NOT NULL REFERENCES public.leads(id) ON DELETE CASCADE,
  from_owner uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  to_owner   uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  changed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  note       text,
  changed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.lead_owner_changes ENABLE ROW LEVEL SECURITY;
CREATE POLICY lead_owner_changes_select ON public.lead_owner_changes FOR SELECT TO authenticated USING (is_admin());

REVOKE ALL ON public.member_bp_links, public.bp_link_opens, public.leads, public.lead_invites, public.lead_owner_changes
  FROM PUBLIC, anon;
GRANT SELECT ON public.member_bp_links, public.bp_link_opens, public.leads, public.lead_invites, public.lead_owner_changes
  TO authenticated;

-- Today's anonymous visitor hash, as record_share_link_visit makes it (2612-DEV-921).
CREATE OR REPLACE FUNCTION private.bp_visitor_hash(p_ip text, p_user_agent text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_day  date := (now() AT TIME ZONE 'Europe/Sofia')::date;
  v_salt text;
BEGIN
  INSERT INTO private.visit_salt (day, salt)
    VALUES (v_day, encode(extensions.gen_random_bytes(32), 'hex'))
    ON CONFLICT (day) DO NOTHING;
  DELETE FROM private.visit_salt WHERE day < v_day;
  SELECT salt INTO v_salt FROM private.visit_salt WHERE day = v_day;
  RETURN encode(extensions.digest(
    v_salt || '|' || coalesce(p_ip, '') || '|' || coalesce(left(p_user_agent, 512), ''), 'sha256'), 'hex');
END $$;
REVOKE ALL ON FUNCTION private.bp_visitor_hash(text, text) FROM PUBLIC, anon, authenticated;

-- The /bp beacon for ?s=<code>. True when counted; false for an unknown code or the link's owner.
CREATE OR REPLACE FUNCTION public.record_bp_link_open(p_code text, p_ip text, p_user_agent text, p_profile_id uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_owner uuid;
  v_hash  text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;
  SELECT profile_id INTO v_owner FROM public.member_bp_links WHERE code = p_code;
  IF v_owner IS NULL OR v_owner = p_profile_id THEN
    RETURN false;
  END IF;
  v_hash := CASE WHEN p_profile_id IS NOT NULL THEN 'profile:' || p_profile_id::text
                 ELSE private.bp_visitor_hash(p_ip, p_user_agent) END;
  INSERT INTO public.bp_link_opens AS o (link_profile_id, visit_day, visitor_hash)
    VALUES (v_owner, (now() AT TIME ZONE 'Europe/Sofia')::date, v_hash)
    ON CONFLICT (link_profile_id, visit_day, visitor_hash)
    DO UPDATE SET opens = o.opens + 1, last_seen = now();
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.record_bp_link_open(text, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_bp_link_open(text, text, text, uuid) TO service_role;

-- At a /bp registration: the lead and its owner. A member (signed in, or whose
-- contact address it is) is not a lead: owner NULL, lead NULL. The candidate is
-- the earliest member link this device opened today, else the link in this
-- request; it becomes the owner only if the lead has none yet. Atomic under
-- concurrent registrations through ON CONFLICT.
CREATE OR REPLACE FUNCTION public.bp_claim_lead(
  p_email text, p_name text, p_code text, p_ip text, p_user_agent text, p_profile_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_email  text := lower(btrim(coalesce(p_email, '')));
  v_link   uuid;
  v_device uuid;
  v_cand   uuid;
  v_id     uuid;
  v_owner  uuid;
  v_fresh  boolean;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;
  IF v_email = '' OR p_profile_id IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.profiles WHERE lower(btrim(contact_email)) = v_email) THEN
    RETURN jsonb_build_object('lead_id', NULL, 'owner_profile_id', NULL, 'member', true);
  END IF;

  IF p_code IS NOT NULL THEN
    SELECT profile_id INTO v_link FROM public.member_bp_links WHERE code = p_code;
  END IF;
  SELECT link_profile_id INTO v_device FROM public.bp_link_opens
    WHERE visit_day = (now() AT TIME ZONE 'Europe/Sofia')::date
      AND visitor_hash = private.bp_visitor_hash(p_ip, p_user_agent)
    ORDER BY first_seen LIMIT 1;
  v_cand := coalesce(v_device, v_link);

  INSERT INTO public.leads AS l (email, name, owner_profile_id, first_source)
    VALUES (v_email, nullif(btrim(p_name), ''), v_cand, CASE WHEN v_cand IS NULL THEN 'direct' ELSE 'member_link' END)
    ON CONFLICT (email) DO UPDATE SET
      last_seen_at = now(),
      name = coalesce(l.name, EXCLUDED.name),
      owner_profile_id = coalesce(l.owner_profile_id, EXCLUDED.owner_profile_id)
    RETURNING l.id, l.owner_profile_id, (l.xmax = 0) INTO v_id, v_owner, v_fresh;

  INSERT INTO public.lead_invites (lead_id, profile_id)
    SELECT v_id, x FROM unnest(ARRAY[v_device, v_link]) AS x WHERE x IS NOT NULL
    ON CONFLICT DO NOTHING;

  RETURN jsonb_build_object('lead_id', v_id, 'owner_profile_id', v_owner, 'member', false, 'new', v_fresh);
END $$;
REVOKE ALL ON FUNCTION public.bp_claim_lead(text, text, text, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bp_claim_lead(text, text, text, text, text, uuid) TO service_role;

-- An admin's reassignment, the only way an owner changes. Audited.
CREATE OR REPLACE FUNCTION public.bp_reassign_lead_owner(p_lead uuid, p_owner uuid, p_actor uuid, p_note text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_from uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;
  SELECT owner_profile_id INTO v_from FROM public.leads WHERE id = p_lead FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'lead not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_from IS NOT DISTINCT FROM p_owner THEN
    RETURN;
  END IF;
  UPDATE public.leads SET owner_profile_id = p_owner WHERE id = p_lead;
  INSERT INTO public.lead_owner_changes (lead_id, from_owner, to_owner, changed_by, note)
    VALUES (p_lead, v_from, p_owner, p_actor, nullif(btrim(p_note), ''));
END $$;
REVOKE ALL ON FUNCTION public.bp_reassign_lead_owner(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bp_reassign_lead_owner(uuid, uuid, uuid, text) TO service_role;

-- A lead who becomes a member is marked, never deleted: the history stays.
CREATE OR REPLACE FUNCTION public.fn_mark_lead_member()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.contact_email IS NOT NULL AND btrim(NEW.contact_email) <> '' THEN
    UPDATE public.leads SET member_profile_id = NEW.id
    WHERE email = lower(btrim(NEW.contact_email)) AND member_profile_id IS NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_profiles_mark_lead_member
  AFTER INSERT OR UPDATE OF contact_email ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.fn_mark_lead_member();
