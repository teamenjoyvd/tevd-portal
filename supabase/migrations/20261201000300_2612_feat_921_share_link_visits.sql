-- 2612-DEV-921: count real invite-link opens.
--
-- An open is recorded only by the register page's script (a beacon), so
-- link-preview bots, which run no scripts, don't count. One row per link, Sofia
-- day and visitor; `opens` counts repeats. A signed-in member is keyed by their
-- profile; anyone else by a hash of IP + user agent + a secret that changes every
-- day. Nothing is stored in the browser, and the secret is deleted the next day,
-- so yesterday's hashes can no longer be linked to an IP.
--
-- The secret lives in the `private` schema, which the API doesn't serve and
-- anon/authenticated can't use: IPv4 is small enough to brute-force a hash if the
-- secret leaked.
--
-- ROLLBACK:
--   DROP FUNCTION IF EXISTS public.record_share_link_visit(text, text, text, uuid);
--   DROP TABLE IF EXISTS public.share_link_visits;
--   DROP TABLE IF EXISTS private.visit_salt;
--   DROP SCHEMA IF EXISTS private;

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS private.visit_salt (
  day  date PRIMARY KEY,
  salt text NOT NULL
);
REVOKE ALL ON private.visit_salt FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.share_link_visits (
  link_id      uuid        NOT NULL REFERENCES public.event_share_links(id) ON DELETE CASCADE,
  visit_day    date        NOT NULL,
  visitor_hash text        NOT NULL,
  -- The link's owner, copied so the read policy needs no join through
  -- event_share_links (which members can't read under RLS).
  owner_id     uuid        NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  profile_id   uuid        NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  opens        integer     NOT NULL DEFAULT 1 CHECK (opens > 0),
  first_seen   timestamptz NOT NULL DEFAULT now(),
  last_seen    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (link_id, visit_day, visitor_hash)
);

COMMENT ON TABLE public.share_link_visits IS
  'Invite-link opens recorded by the register page beacon (2612-DEV-921). One row per link, Sofia day and visitor.';

ALTER TABLE public.share_link_visits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.share_link_visits FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.share_link_visits TO authenticated;

DROP POLICY IF EXISTS share_link_visits_select ON public.share_link_visits;
CREATE POLICY share_link_visits_select ON public.share_link_visits
  FOR SELECT TO authenticated
  USING (is_admin() OR owner_id = get_my_profile_id());

-- Returns true when the open was counted, false when it was not (unknown or
-- revoked link, or the link's owner).
CREATE OR REPLACE FUNCTION public.record_share_link_visit(
  p_token      text,
  p_ip         text,
  p_user_agent text,
  p_profile_id uuid
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_link  public.event_share_links%ROWTYPE;
  v_day   date := (now() AT TIME ZONE 'Europe/Sofia')::date;
  v_salt  text;
  v_hash  text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'record_share_link_visit: service role only' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_link FROM public.event_share_links WHERE token = p_token;
  IF NOT FOUND OR v_link.revoked_at IS NOT NULL THEN
    RETURN false;
  END IF;
  IF p_profile_id IS NOT NULL AND p_profile_id = v_link.profile_id THEN
    RETURN false;
  END IF;

  IF p_profile_id IS NOT NULL THEN
    v_hash := 'profile:' || p_profile_id::text;
  ELSE
    INSERT INTO private.visit_salt (day, salt)
      VALUES (v_day, encode(extensions.gen_random_bytes(32), 'hex'))
      ON CONFLICT (day) DO NOTHING;
    DELETE FROM private.visit_salt WHERE day < v_day;
    SELECT salt INTO v_salt FROM private.visit_salt WHERE day = v_day;
    v_hash := encode(extensions.digest(
      v_salt || '|' || coalesce(p_ip, '') || '|' || coalesce(left(p_user_agent, 512), ''), 'sha256'), 'hex');
  END IF;

  INSERT INTO public.share_link_visits AS v (link_id, visit_day, visitor_hash, owner_id, profile_id)
    VALUES (v_link.id, v_day, v_hash, v_link.profile_id, p_profile_id)
    ON CONFLICT (link_id, visit_day, visitor_hash)
    DO UPDATE SET opens = v.opens + 1, last_seen = now();
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.record_share_link_visit(text, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_share_link_visit(text, text, text, uuid) TO service_role;
