-- 2612-DEV-960: one email a day to admins with what Needs attention holds.
-- 05:00 UTC is 07:00 in Sofia in winter, 08:00 in summer. The job sends
-- nothing when the list is empty. No 'app_base_url' row (DEV, local) means no call.
--
-- ROLLBACK: SELECT cron.unschedule('admin-attention-digest');

SELECT cron.schedule(
  'admin-attention-digest',
  '0 5 * * *',
  $$
  SELECT net.http_post(
    url := b.decrypted_secret || '/api/internal/jobs/admin-attention-digest',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-sync-secret', s.decrypted_secret),
    body := '{}'::jsonb
  )
  FROM vault.decrypted_secrets b, vault.decrypted_secrets s
  WHERE b.name = 'app_base_url' AND s.name = 'sync_secret';
  $$
);
