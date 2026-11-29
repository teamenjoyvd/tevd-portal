-- ROLLBACK: SELECT cron.unschedule('cron-job-run-details-purge');
--           then re-run the five cron.schedule blocks of
--           20260705000900_notification_cron.sql (deliver-inapp-notifications at
--           '*/5 * * * *', PROD's schedule before this migration) and
--           20260407000000_fix_calendar_sync_cron_use_pg_net.sql.
-- ============================================================
-- [2611-DEV-768] Notification and calendar crons: call out only when there is
-- work, call the project the cron runs in, purge cron history.
--
-- 1. The two delivery jobs fired 288 times a day each, for 19 queued rows in 30
--    days. Each now calls its edge function only when a due row exists — the
--    exact condition claim_due_notifications claims by, served by
--    notification_queue_send_at_status_idx. An idle tick is one cheap query.
--    Cron jobs run as the role that scheduled them (the migration role), which
--    bypasses RLS, so no helper function is needed.
--
-- 2. Every HTTP job hardcoded the PROD functions URL, so DEV's crons called PROD
--    and got 401. The base URL now comes from the Vault secret `project_url`
--    (e.g. https://<ref>.supabase.co), so each project calls itself.
--    Until `project_url` exists in a project's Vault, the PROD URL is used, which
--    is exactly the behaviour before this migration. That keeps PROD delivering
--    between this migration landing and the secret being added by hand.
--
-- 3. cron.job_run_details was never purged (47% of the PROD database). A daily
--    job keeps 7 days.
--
-- cron.schedule upserts by job name, so no unschedule is needed. Schedules are
-- unchanged except deliver-inapp-notifications, which this codifies at */5
-- (PROD was hand-edited to */5; the repo said * * * * *).
-- ============================================================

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
  );
  $$
);

SELECT cron.schedule(
  'deliver-inapp-notifications',
  '*/5 * * * *',
  $$
  SELECT net.http_post(
    url := rtrim(coalesce(
             (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url' LIMIT 1),
             'https://ynykjpnetfwqzdnsgkkg.supabase.co'), '/')
           || '/functions/v1/deliver-inapp-notifications',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-sync-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'sync_secret' LIMIT 1)
    ),
    body := '{}'::jsonb
  )
  WHERE EXISTS (
    SELECT 1 FROM public.notification_queue
    WHERE channel = 'in_app' AND status IN ('pending', 'failed') AND send_at <= now()
  );
  $$
);

SELECT cron.schedule(
  'enqueue-document-expiry',
  '0 8 * * *',
  $$
  SELECT net.http_post(
    url := rtrim(coalesce(
             (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url' LIMIT 1),
             'https://ynykjpnetfwqzdnsgkkg.supabase.co'), '/')
           || '/functions/v1/enqueue-document-expiry',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-sync-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'sync_secret' LIMIT 1)
    ),
    body := '{}'::jsonb
  );
  $$
);

SELECT cron.schedule(
  'notification-cleanup',
  '0 0 * * 0',
  $$
  SELECT net.http_post(
    url := rtrim(coalesce(
             (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url' LIMIT 1),
             'https://ynykjpnetfwqzdnsgkkg.supabase.co'), '/')
           || '/functions/v1/notification-cleanup',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-sync-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'sync_secret' LIMIT 1)
    ),
    body := '{}'::jsonb
  );
  $$
);

SELECT cron.schedule(
  'sync-google-calendar',
  '0 * * * *',
  $$
  SELECT net.http_post(
    url := rtrim(coalesce(
             (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url' LIMIT 1),
             'https://ynykjpnetfwqzdnsgkkg.supabase.co'), '/')
           || '/functions/v1/sync-google-calendar',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-sync-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'sync_secret' LIMIT 1)
    ),
    body := '{}'::jsonb
  );
  $$
);

SELECT cron.schedule(
  'cron-job-run-details-purge',
  '30 3 * * *',
  $$ DELETE FROM cron.job_run_details WHERE end_time < now() - interval '7 days' $$
);
