-- ROLLBACK: re-create public.fn_schedule_admission_reminders_record from
--           20261130000800_2611_feat_907_admission_reminders.sql (no series_key
--           column, no Monday condition). The 15-minute rows deleted below are not
--           restored; re-saving each Monday admission's status would re-queue them.
-- ============================================================
-- [2612-DEV-1030] One reminder email an hour before each Monday session (ADR-024)
--
-- Admissions already get a reminder an hour and 15 minutes before (2611-DEV-907),
-- guests included, skipped for a revoked place or a cancelled event. ADR-024 wants
-- one for the Monday Business Preview: the 15-minute one is no longer queued for
-- series 'monday', and those already queued are dropped. The Join button is the
-- edge function's (deliver-email-notifications).
-- ============================================================

CREATE OR REPLACE FUNCTION public.fn_schedule_admission_reminders_record(p_admission_id uuid, p_start_time timestamp with time zone, p_event_title text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_row RECORD;
  v_1h_enabled boolean;
  v_15m_enabled boolean;
  v_at timestamptz;
  v_type public.notification_queue_type;
BEGIN
  SELECT a.attendee_name AS name, a.event_id,
         COALESCE(nullif(btrim(a.attendee_email), ''), nullif(btrim(tp.holder_email), ''), p.contact_email) AS recipient,
         ce.reminders_enabled, ce.series_key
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
        -- ADR-024: a Monday Business Preview place gets one reminder, the hour before.
        AND v_row.series_key IS DISTINCT FROM 'monday'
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
END $function$;


DELETE FROM public.notification_queue q
USING public.calendar_events ce
WHERE ce.id = q.event_id
  AND ce.series_key = 'monday'
  AND q.admission_id IS NOT NULL
  AND q.type = 'event_reminder_15m'
  AND q.status IN ('pending', 'failed');
