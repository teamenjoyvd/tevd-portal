-- ROLLBACK: ALTER TABLE public.notification_queue ADD COLUMN registration_id uuid;
--           ALTER TABLE public.notification_delivery_log ADD COLUMN registration_id uuid;
--           then restore notification_queue_profile_type_channel_active_idx with
--           WHERE (registration_id IS NULL AND status IN ('pending','failed')) and the
--           enqueue_notification body from 20260705000700_notification_rpcs.sql.
--           Deleted leftover queue rows are not restored (they could not be sent).
-- ============================================================
-- [2612-DEV-950] Drop the always-empty registration_id columns (roadmap R10, last step)
--
-- notification_queue.registration_id and notification_delivery_log
-- .registration_id pointed at guest_registrations, dropped in 2612-DEV-948,
-- which also stopped the app and the edge function writing them.
--
-- enqueue_notification upserts on a partial unique index whose predicate is
-- registration_id IS NULL; dropping the column would drop that index and break
-- the upsert. It is recreated on admission_id IS NULL: admission reminders
-- leave profile_id NULL, so they never met the profile index either way, and
-- the coverage is unchanged.
--
-- A queue row left with only a registration_id could no longer be told apart
-- from an ordinary reminder once the column goes, so those are deleted first.
-- ============================================================

DELETE FROM public.notification_queue
WHERE registration_id IS NOT NULL AND admission_id IS NULL;

DROP INDEX public.notification_queue_profile_type_channel_active_idx;
CREATE UNIQUE INDEX notification_queue_profile_type_channel_active_idx
  ON public.notification_queue (profile_id, type, channel)
  WHERE (admission_id IS NULL AND status IN ('pending', 'failed'));

CREATE OR REPLACE FUNCTION public.enqueue_notification(p_profile_id uuid, p_type notification_queue_type, p_channel notification_channel, p_payload jsonb, p_send_at timestamp with time zone DEFAULT now())
 RETURNS notification_queue
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_row public.notification_queue;
  v_max_attempts integer;
BEGIN
  -- Perform security check
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access denied';
  END IF;

  -- Determine max_attempts: 3 if channel is 'email', else 5
  IF p_channel = 'email'::public.notification_channel THEN
    v_max_attempts := 3;
  ELSE
    v_max_attempts := 5;
  END IF;

  -- Insert new row into public.notification_queue, or update if active profile-scoped notification already exists
  INSERT INTO public.notification_queue (
    profile_id,
    type,
    channel,
    status,
    payload,
    send_at,
    attempts,
    max_attempts
  )
  VALUES (
    p_profile_id,
    p_type,
    p_channel,
    'pending',
    p_payload,
    p_send_at,
    0,
    v_max_attempts
  )
  ON CONFLICT (profile_id, type, channel) WHERE (admission_id IS NULL AND status IN ('pending', 'failed'))
  DO UPDATE SET
    payload = EXCLUDED.payload,
    send_at = EXCLUDED.send_at,
    attempts = 0,
    last_error = NULL,
    updated_at = now()
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$function$;

ALTER TABLE public.notification_queue DROP COLUMN registration_id;
ALTER TABLE public.notification_delivery_log DROP COLUMN registration_id;
