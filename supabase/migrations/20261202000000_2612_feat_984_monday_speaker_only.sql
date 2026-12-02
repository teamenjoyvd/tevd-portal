-- [2612-DEV-984] Monday meetings have just a Speaker role (owner's rule, 02.12).
-- New events start with the column default {HOST,SPEAKER,PRODUCTS}. An event
-- made by the Google sync or a Zoom import that starts on a Monday in Sofia
-- now gets {SPEAKER} instead. Admin-made events keep what the form chose, and
-- an event whose roles are not the default is left alone.
--
-- ROLLBACK: DROP TRIGGER trg_monday_speaker_only ON public.calendar_events;
--           DROP FUNCTION public.monday_speaker_only();
--           The roles this migration changed are not restored: they were the
--           untouched default on Mondays, which is what the rule replaces.

CREATE OR REPLACE FUNCTION public.monday_speaker_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.source IN ('google', 'zoom')
     AND extract(isodow FROM NEW.start_time AT TIME ZONE 'Europe/Sofia') = 1
     AND NEW.available_roles = '{HOST,SPEAKER,PRODUCTS}'::text[] THEN
    NEW.available_roles := '{SPEAKER}'::text[];
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_monday_speaker_only ON public.calendar_events;
CREATE TRIGGER trg_monday_speaker_only
  BEFORE INSERT ON public.calendar_events
  FOR EACH ROW EXECUTE FUNCTION public.monday_speaker_only();

-- Mondays already stored with the default roles. A Host or Products role that
-- someone holds or asked for keeps the event as it is.
UPDATE public.calendar_events e
SET available_roles = '{SPEAKER}'::text[]
WHERE e.source IN ('google', 'zoom')
  AND extract(isodow FROM e.start_time AT TIME ZONE 'Europe/Sofia') = 1
  AND e.available_roles = '{HOST,SPEAKER,PRODUCTS}'::text[]
  AND NOT EXISTS (
    SELECT 1 FROM public.event_role_requests r
    WHERE r.event_id = e.id
      AND r.role_label IS DISTINCT FROM 'SPEAKER'
      AND r.status IN ('pending', 'approved')
  );
