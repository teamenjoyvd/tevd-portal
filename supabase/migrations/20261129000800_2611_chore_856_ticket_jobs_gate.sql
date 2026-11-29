-- ROLLBACK: re-run the cron.schedule('ticket-jobs', ...) block of
--           20261124000400_2611_feat_776_ticket_device_codes.sql (same name, so
--           it replaces this one).
-- ============================================================
-- [2611-DEV-856] ticket-jobs: call each job only when it has work.
--
-- Every minute from 06:00 Sofia, the job posted to both app jobs whether or not
-- either had anything to do (up to 2,160 calls a day). Each job is now called
-- only when a row exists that it would act on. An idle tick is two EXISTS
-- queries and no HTTP call. Same pattern as 20261129000000 (#768).
--
-- tickets-heal-zoom: the healPendingAdmissions query (lib/server/tickets/redeem.ts),
--   with "today in Sofia" widened to 26 hours either side of now. The wider
--   window is a superset, even on a clock-change day, so the gate never skips
--   work the handler would do. 2 = MAX_ZOOM_ATTEMPTS. Change both together.
-- tickets-retry-email: the retryPassEmails query (lib/server/tickets/pass-email.ts).
--   3 = MAX_EMAIL_ATTEMPTS. Change both together.
--
-- Schedule, hours and the 'app_base_url' rule (no row on DEV or local means no
-- call) are unchanged. cron.schedule upserts by name.
-- ============================================================

SELECT cron.schedule(
  'ticket-jobs',
  '* * * * *',
  $$
  SELECT net.http_post(
    url := b.decrypted_secret || '/api/internal/jobs/' || j.name,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-sync-secret', s.decrypted_secret),
    body := '{}'::jsonb
  )
  FROM vault.decrypted_secrets b, vault.decrypted_secrets s,
       (
         SELECT 'tickets-heal-zoom' AS name
         WHERE EXISTS (
           SELECT 1
           FROM public.ticket_admissions a
           JOIN public.calendar_events e ON e.id = a.event_id
           WHERE a.status = 'pending_zoom'
             AND a.zoom_attempts < 2
             AND a.attended_online_at IS NULL
             AND e.start_time >= now() - interval '26 hours'
             AND e.start_time < now() + interval '26 hours'
         )
         UNION ALL
         SELECT 'tickets-retry-email'
         WHERE EXISTS (
           SELECT 1
           FROM public.ticket_passes p
           WHERE p.order_id IS NOT NULL
             AND p.status = 'active'
             AND p.email_sent_at IS NULL
             AND p.email_attempts < 3
         )
       ) AS j
  WHERE b.name = 'app_base_url' AND s.name = 'sync_secret'
    AND extract(hour FROM now() AT TIME ZONE 'Europe/Sofia') >= 6;
  $$
);
