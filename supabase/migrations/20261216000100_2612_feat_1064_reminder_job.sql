-- ROLLBACK: SELECT cron.unschedule('event-reminders');
--           DROP FUNCTION IF EXISTS public.claim_due_reminders(text, integer);
--           then re-run claim_due_notifications from 20260705000700_notification_rpcs.sql
--           and the deliver-email-notifications cron block of
--           20261129000000_2611_chore_768_cron_gate_and_purge.sql.
-- ============================================================
-- [2612-DEV-1064] Event reminders are sent by a portal job (ADR-018, ADR-025)
--
-- The edge function could not use the portal's email design, and took 10 emails
-- every 5 minutes: with 100 people the last "hour before" reminder left 45
-- minutes late. The job event-reminders (lib/server/event-reminders.ts) runs
-- every minute while one is due and takes 40.
--
-- * claim_due_reminders: claims them, with any left claimed for 5 minutes by a
--   run that died.
-- * claim_due_notifications: leaves reminders alone, so the edge function keeps
--   only document expiry. Until the portal deploy that has the job is live, due
--   reminders wait in the queue.
-- * 'app_base_url' rule as for ticket-jobs: no row on DEV or local, no call.
-- ============================================================

CREATE OR REPLACE FUNCTION public.claim_due_notifications(
  p_channel public.notification_channel,
  p_worker_id text,
  p_limit integer DEFAULT 10
)
RETURNS SETOF public.notification_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access denied';
  END IF;

  RETURN QUERY
  WITH target_rows AS (
    SELECT id
    FROM public.notification_queue
    WHERE channel = p_channel
      AND type NOT IN ('event_reminder_1h', 'event_reminder_15m')
      AND status IN ('pending', 'failed')
      AND send_at <= now()
    ORDER BY send_at ASC
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.notification_queue n
  SET status = 'claimed',
      claimed_at = now(),
      claimed_by = p_worker_id,
      attempts = n.attempts + 1
  FROM target_rows t
  WHERE n.id = t.id
  RETURNING n.*;
END;
$$;

CREATE FUNCTION public.claim_due_reminders(p_worker_id text, p_limit integer DEFAULT 40)
RETURNS SETOF public.notification_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  RETURN QUERY
  WITH target_rows AS (
    SELECT id
    FROM public.notification_queue
    WHERE channel = 'email'
      AND type IN ('event_reminder_1h', 'event_reminder_15m')
      AND send_at <= now()
      AND (
        status IN ('pending', 'failed')
        OR (status = 'claimed' AND claimed_at < now() - interval '5 minutes' AND attempts < max_attempts)
      )
    ORDER BY send_at ASC
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.notification_queue n
  SET status = 'claimed',
      claimed_at = now(),
      claimed_by = p_worker_id,
      attempts = n.attempts + 1
  FROM target_rows t
  WHERE n.id = t.id
  RETURNING n.*;
END;
$$;
REVOKE ALL ON FUNCTION public.claim_due_reminders(text, integer) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_due_reminders(text, integer) TO service_role;

SELECT cron.schedule(
  'deliver-email-notifications',
  '*/5 * * * *',
  $$
  SELECT net.http_post(
    url := rtrim(coalesce(
             (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url' LIMIT 1),
             'https://ynykjpnetfwqzdnsgkkg.supabase.co'), '/')
           || '/functions/v1/deliver-email-notifications',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-sync-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'sync_secret' LIMIT 1)
    ),
    body := '{}'::jsonb
  )
  WHERE EXISTS (
    SELECT 1 FROM public.notification_queue
    WHERE channel = 'email' AND status IN ('pending', 'failed') AND send_at <= now()
      AND type NOT IN ('event_reminder_1h', 'event_reminder_15m')
  );
  $$
);

-- The same condition claim_due_reminders claims by. Change both together.
SELECT cron.schedule(
  'event-reminders',
  '* * * * *',
  $$
  SELECT net.http_post(
    url := b.decrypted_secret || '/api/internal/jobs/event-reminders',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-sync-secret', s.decrypted_secret),
    body := '{}'::jsonb
  )
  FROM vault.decrypted_secrets b, vault.decrypted_secrets s
  WHERE b.name = 'app_base_url' AND s.name = 'sync_secret'
    AND EXISTS (
      SELECT 1 FROM public.notification_queue
      WHERE channel = 'email'
        AND type IN ('event_reminder_1h', 'event_reminder_15m')
        AND send_at <= now()
        AND (
          status IN ('pending', 'failed')
          OR (status = 'claimed' AND claimed_at < now() - interval '5 minutes' AND attempts < max_attempts)
        )
    );
  $$
);
