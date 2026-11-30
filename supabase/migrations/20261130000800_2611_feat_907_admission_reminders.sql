-- ROLLBACK: DROP TRIGGER IF EXISTS trg_schedule_admission_reminders ON public.ticket_admissions;
--           DROP FUNCTION IF EXISTS public.fn_schedule_admission_reminders();
--           DROP FUNCTION IF EXISTS public.fn_schedule_admission_reminders_record(uuid, timestamptz, text);
--           DELETE FROM public.notification_queue WHERE admission_id IS NOT NULL;
--           ALTER TABLE public.notification_queue DROP COLUMN admission_id;
--           then re-run fn_reschedule_guest_reminders from 20260705000800_notification_triggers.sql.
-- ============================================================
-- [2611-DEV-907] Event reminders for ticket admissions (ADR-022 step 4e, part)
--
-- Reminders were queued only by a trigger on guest_registrations, so a ticket
-- admission never got one. This must land before any registration writer
-- moves to admissions (4b), or guests would silently stop getting reminders.
--
-- Same rules as fn_schedule_guest_reminders_record: the event's
-- reminders_enabled, the two global settings, 1 hour and 15 minutes before.
-- Two additions:
--   * only a place booked ahead: a door admission (walk_in, door_purchase,
--     qr, search) is made in the room, and gets none;
--   * nothing in the past: an admission made 10 minutes before the start gets
--     no 1-hour reminder (the guest trigger would send it at once).
-- Recipient: the attendee's address, else the pass holder's, else the
-- holder's profile contact address; none, nothing is queued.
--
-- Start-time and title changes already follow: fn_reschedule_guest_reminders
-- updates queue rows by event_id. Its "reminders turned back on" branch only
-- walked guest rows, so it now walks admissions too.
-- Delivery (deliver-email-notifications) skips a revoked admission and an
-- address whose last email to this admission bounced.
-- ============================================================

ALTER TABLE public.notification_queue
  ADD COLUMN admission_id uuid REFERENCES public.ticket_admissions(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX notification_queue_admission_type_key
  ON public.notification_queue (admission_id, type) WHERE admission_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.fn_schedule_admission_reminders_record(
  p_admission_id uuid, p_start_time timestamptz, p_event_title text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_row RECORD;
  v_1h_enabled boolean;
  v_15m_enabled boolean;
  v_at timestamptz;
  v_type public.notification_queue_type;
BEGIN
  SELECT a.attendee_name AS name, a.event_id,
         COALESCE(nullif(btrim(a.attendee_email), ''), nullif(btrim(tp.holder_email), ''), p.contact_email) AS recipient,
         ce.reminders_enabled
    INTO v_row
  FROM public.ticket_admissions a
  JOIN public.ticket_passes tp ON tp.id = a.pass_id
  JOIN public.calendar_events ce ON ce.id = a.event_id
  LEFT JOIN public.profiles p ON p.id = tp.holder_profile_id
  WHERE a.id = p_admission_id
    AND a.status IN ('pending_zoom', 'active')
    AND a.admitted_via NOT IN ('walk_in', 'door_purchase', 'qr', 'search');
  IF NOT FOUND OR v_row.recipient IS NULL OR NOT coalesce(v_row.reminders_enabled, true) THEN
    RETURN;
  END IF;

  SELECT (value::jsonb = '"true"'::jsonb) INTO v_1h_enabled FROM public.settings WHERE key = 'reminders_1hr_enabled';
  SELECT (value::jsonb = '"true"'::jsonb) INTO v_15m_enabled FROM public.settings WHERE key = 'reminders_15min_enabled';

  FOR v_type, v_at IN
    SELECT 'event_reminder_1h'::public.notification_queue_type, p_start_time - interval '1 hour'
      WHERE coalesce(v_1h_enabled, true)
    UNION ALL
    SELECT 'event_reminder_15m'::public.notification_queue_type, p_start_time - interval '15 minutes'
      WHERE coalesce(v_15m_enabled, true)
  LOOP
    CONTINUE WHEN v_at <= now();
    INSERT INTO public.notification_queue
      (admission_id, event_id, type, channel, status, payload, send_at, attempts, max_attempts)
    VALUES
      (p_admission_id, v_row.event_id, v_type, 'email'::public.notification_channel, 'pending',
       jsonb_build_object('email', v_row.recipient, 'name', v_row.name, 'event_title', p_event_title),
       v_at, 0, 3)
    ON CONFLICT (admission_id, type) WHERE admission_id IS NOT NULL DO UPDATE SET
      status = 'pending', attempts = 0, send_at = EXCLUDED.send_at, payload = EXCLUDED.payload,
      sent_at = NULL, last_error = NULL
    WHERE notification_queue.status IN ('pending', 'failed');
  END LOOP;
END $$;
REVOKE EXECUTE ON FUNCTION public.fn_schedule_admission_reminders_record(uuid, timestamptz, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_schedule_admission_reminders_record(uuid, timestamptz, text) TO service_role;

-- Not callable outside a trigger, so no guard (see 20260811000100 for why).
CREATE OR REPLACE FUNCTION public.fn_schedule_admission_reminders()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_start timestamptz;
  v_title text;
BEGIN
  DELETE FROM public.notification_queue
  WHERE admission_id = NEW.id AND status IN ('pending', 'failed');
  IF NEW.status IN ('pending_zoom', 'active') THEN
    SELECT start_time, title INTO v_start, v_title FROM public.calendar_events WHERE id = NEW.event_id;
    IF v_start IS NOT NULL THEN
      PERFORM public.fn_schedule_admission_reminders_record(NEW.id, v_start, v_title);
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- Re-queuing is idempotent: a reminder already sent is not touched (the
-- upsert only revives pending or failed rows), so pending_zoom -> active is safe.
CREATE TRIGGER trg_schedule_admission_reminders
  AFTER INSERT OR UPDATE OF status, attendee_email, attendee_name ON public.ticket_admissions
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_schedule_admission_reminders();

-- Same as 20260705000800 except the re-enable branch also walks admissions.
CREATE OR REPLACE FUNCTION public.fn_reschedule_guest_reminders()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_guest RECORD;
  v_adm RECORD;
BEGIN
  IF NEW.reminders_enabled = false THEN
    DELETE FROM public.notification_queue
    WHERE event_id = NEW.id AND status IN ('pending', 'failed');
  ELSIF (OLD.reminders_enabled = false OR OLD.reminders_enabled IS NULL) AND NEW.reminders_enabled = true THEN
    FOR v_guest IN
      SELECT id FROM public.guest_registrations WHERE event_id = NEW.id AND status = 'confirmed'
    LOOP
      PERFORM public.fn_schedule_guest_reminders_record(v_guest.id, NEW.start_time, NEW.title);
    END LOOP;
    FOR v_adm IN
      SELECT id FROM public.ticket_admissions WHERE event_id = NEW.id AND status IN ('pending_zoom', 'active')
    LOOP
      PERFORM public.fn_schedule_admission_reminders_record(v_adm.id, NEW.start_time, NEW.title);
    END LOOP;
  ELSIF NEW.start_time IS DISTINCT FROM OLD.start_time OR NEW.title IS DISTINCT FROM OLD.title THEN
    UPDATE public.notification_queue
    SET send_at = (
          CASE
            WHEN type = 'event_reminder_1h'::public.notification_queue_type THEN NEW.start_time - INTERVAL '1 hour'
            WHEN type = 'event_reminder_15m'::public.notification_queue_type THEN NEW.start_time - INTERVAL '15 minutes'
          END
        ),
        payload = jsonb_set(payload, '{event_title}', to_jsonb(NEW.title))
    WHERE event_id = NEW.id
      AND status IN ('pending', 'failed');
  END IF;
  RETURN NEW;
END $$;
