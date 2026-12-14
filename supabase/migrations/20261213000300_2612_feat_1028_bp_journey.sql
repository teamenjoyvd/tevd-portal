-- ROLLBACK:
--   DROP FUNCTION IF EXISTS public.bp_attach_device(uuid, uuid, text, text);
--   DROP FUNCTION IF EXISTS public.bp_log_step(text, uuid, text, text, uuid, text, text, text, uuid);
--   DROP TABLE IF EXISTS public.bp_journey, public.bp_devices;
-- ============================================================
-- [2612-DEV-1028] The /bp journey log (ADR-024)
--
-- One row per step a person takes on /bp: opened (the page's beacon, so link
-- previews don't count), form started, submitted, the result (new, returning,
-- member, refused with its reason), the Zoom registration, Join pressed, and
-- page errors. Emails, reminders, time in the meeting and minutes are already
-- kept (notification_delivery_log, ticket_admissions); the admin timeline reads
-- them from there.
--
-- Before registration a step carries only the daily visitor hash (no cookie,
-- 2612-DEV-921). At registration bp_attach_device ties that day's anonymous
-- steps from the device to the lead and returns a device id, which the server
-- keeps in a long-lived cookie; later steps carry it. Rows stay until an admin
-- purges them (no roll-up). Admins read; only the service role writes.
-- ============================================================

CREATE TABLE public.bp_devices (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id      uuid REFERENCES public.leads(id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bp_devices_lead ON public.bp_devices (lead_id);
ALTER TABLE public.bp_devices ENABLE ROW LEVEL SECURITY;
CREATE POLICY bp_devices_select ON public.bp_devices FOR SELECT TO authenticated USING (is_admin());

CREATE TABLE public.bp_journey (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at              timestamptz NOT NULL DEFAULT now(),
  event_id        uuid REFERENCES public.calendar_events(id) ON DELETE SET NULL,
  lead_id         uuid REFERENCES public.leads(id) ON DELETE CASCADE,
  device_id       uuid REFERENCES public.bp_devices(id) ON DELETE SET NULL,
  visit_day       date NOT NULL DEFAULT (now() AT TIME ZONE 'Europe/Sofia')::date,
  visitor_hash    text,
  link_profile_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  step            text NOT NULL CHECK (step IN
                    ('opened', 'form_started', 'submitted', 'result', 'zoom', 'join_pressed', 'page_error')),
  result          text CHECK (char_length(result) <= 40),
  error_code      text CHECK (char_length(error_code) <= 80),
  admission_id    uuid REFERENCES public.ticket_admissions(id) ON DELETE SET NULL
);
CREATE INDEX bp_journey_event ON public.bp_journey (event_id, step);
CREATE INDEX bp_journey_lead ON public.bp_journey (lead_id, at);
CREATE INDEX bp_journey_anonymous ON public.bp_journey (visit_day, visitor_hash) WHERE lead_id IS NULL;
ALTER TABLE public.bp_journey ENABLE ROW LEVEL SECURITY;
CREATE POLICY bp_journey_select ON public.bp_journey FOR SELECT TO authenticated USING (is_admin());

REVOKE ALL ON public.bp_devices, public.bp_journey FROM PUBLIC, anon;
GRANT SELECT ON public.bp_devices, public.bp_journey TO authenticated;

-- One step. A known device brings its lead; otherwise the step is anonymous,
-- keyed by today's visitor hash. A personal link code names the member.
CREATE OR REPLACE FUNCTION public.bp_log_step(
  p_step text, p_event uuid, p_ip text, p_user_agent text, p_device uuid,
  p_code text, p_result text, p_error text, p_admission uuid
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_lead   uuid;
  v_device uuid;
  v_link   uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;
  IF p_device IS NOT NULL THEN
    UPDATE public.bp_devices SET last_seen_at = now() WHERE id = p_device RETURNING id, lead_id INTO v_device, v_lead;
  END IF;
  IF p_code IS NOT NULL THEN
    SELECT profile_id INTO v_link FROM public.member_bp_links WHERE code = p_code;
  END IF;
  INSERT INTO public.bp_journey (event_id, lead_id, device_id, visitor_hash, link_profile_id, step, result, error_code, admission_id)
  VALUES (p_event, v_lead, v_device, private.bp_visitor_hash(p_ip, p_user_agent), v_link, p_step,
          left(p_result, 40), left(p_error, 80), p_admission);
END $$;
REVOKE ALL ON FUNCTION public.bp_log_step(text, uuid, text, text, uuid, text, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bp_log_step(text, uuid, text, text, uuid, text, text, text, uuid) TO service_role;

-- At registration: the device this person uses from now on (made, or the one
-- its cookie names, moved to this lead), and the day's anonymous steps from the
-- same device joined to the lead. Returns the device id for the cookie.
CREATE OR REPLACE FUNCTION public.bp_attach_device(p_lead uuid, p_device uuid, p_ip text, p_user_agent text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_device uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;
  IF p_device IS NOT NULL THEN
    UPDATE public.bp_devices SET lead_id = p_lead, last_seen_at = now() WHERE id = p_device RETURNING id INTO v_device;
  END IF;
  IF v_device IS NULL THEN
    INSERT INTO public.bp_devices (lead_id) VALUES (p_lead) RETURNING id INTO v_device;
  END IF;
  UPDATE public.bp_journey SET lead_id = p_lead, device_id = v_device
  WHERE lead_id IS NULL
    AND visit_day = (now() AT TIME ZONE 'Europe/Sofia')::date
    AND visitor_hash = private.bp_visitor_hash(p_ip, p_user_agent);
  UPDATE public.bp_journey SET lead_id = p_lead WHERE device_id = v_device AND lead_id IS NULL;
  RETURN v_device;
END $$;
REVOKE ALL ON FUNCTION public.bp_attach_device(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bp_attach_device(uuid, uuid, text, text) TO service_role;
