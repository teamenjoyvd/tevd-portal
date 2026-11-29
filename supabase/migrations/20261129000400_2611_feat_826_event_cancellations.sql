-- 2611-DEV-826: finalising a cancelled event.
--
-- The Next.js job `event-cancellations` (app/api/internal/jobs/[job]) takes
-- each event whose cancel_finalise_at has passed, runs the ticket consequences,
-- tells everyone attached once, drops its queued reminders and sets
-- cancel_finalised_at. This file adds the record of who was told and the cron.

-- One row per person per event. sent_at set = told; a failed send keeps
-- sent_at NULL and counts attempts, so a re-run retries only who is left and
-- gives up on an address after three tries (the event then stays unfinalised,
-- and the admin to-do list, #829, shows it).
CREATE TABLE public.event_cancel_notices (
  event_id   uuid        NOT NULL REFERENCES public.calendar_events(id) ON DELETE CASCADE,
  recipient  text        NOT NULL CHECK (char_length(recipient) > 0),
  kind       text        NOT NULL CHECK (kind IN ('guest', 'member', 'role', 'ticket')),
  attempts   integer     NOT NULL DEFAULT 0,
  sent_at    timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, recipient)
);
ALTER TABLE public.event_cancel_notices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_cancel_notices FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.event_cancel_notices TO service_role;

-- Every 5 minutes, only when an event is due. Calls the app (Vault
-- 'app_base_url', like 'ticket-jobs'); no such secret means no call.
SELECT cron.schedule(
  'event-cancellations',
  '*/5 * * * *',
  $$
  SELECT net.http_post(
    url := rtrim(b.decrypted_secret, '/') || '/api/internal/jobs/event-cancellations',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-sync-secret', s.decrypted_secret),
    body := '{}'::jsonb
  )
  FROM vault.decrypted_secrets b, vault.decrypted_secrets s
  WHERE b.name = 'app_base_url' AND s.name = 'sync_secret'
    AND EXISTS (
      SELECT 1 FROM public.calendar_events
      WHERE cancelled_at IS NOT NULL AND cancel_finalised_at IS NULL AND cancel_finalise_at <= now()
    );
  $$
);

-- ROLLBACK:
-- SELECT cron.unschedule('event-cancellations');
-- DROP TABLE public.event_cancel_notices;
