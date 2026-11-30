-- 2611-DEV-890 (epic #883, ADR-022 step 1b)
-- "Participated" is settled after the session from Zoom's own record.
--
-- ROLLBACK:
--   SELECT cron.unschedule('journey-finalize');
--   DROP INDEX IF EXISTS public.calendar_events_participation_unsettled_idx;
--   ALTER TABLE public.calendar_events DROP COLUMN IF EXISTS participation_settled_at;
--   ALTER TABLE public.ticket_admissions DROP COLUMN IF EXISTS participated_minutes, DROP COLUMN IF EXISTS participation_source;

ALTER TABLE public.ticket_admissions
  ADD COLUMN IF NOT EXISTS participated_minutes integer CHECK (participated_minutes IS NULL OR participated_minutes >= 0),
  ADD COLUMN IF NOT EXISTS participation_source text CHECK (participation_source IS NULL OR participation_source IN ('report', 'webhook'));

ALTER TABLE public.calendar_events
  ADD COLUMN IF NOT EXISTS participation_settled_at timestamptz;

CREATE INDEX IF NOT EXISTS calendar_events_participation_unsettled_idx
  ON public.calendar_events (end_time)
  WHERE participation_settled_at IS NULL AND zoom_event_ref IS NOT NULL;

COMMENT ON COLUMN public.ticket_admissions.participated_minutes IS 'Minutes in the session, settled after it ends (ADR-022 stage 6).';
COMMENT ON COLUMN public.ticket_admissions.participation_source IS 'report = Zoom participants report; webhook = first join to last leave, when the report is unavailable.';
COMMENT ON COLUMN public.calendar_events.participation_settled_at IS 'When journey-finalize settled participation for this session.';

-- Every 15 minutes, only when a Zoom session ended 30 minutes to 7 days ago and
-- is not settled. The window matches journeyFinalize (lib/server/zoom/participation.ts):
-- change both together. No 'app_base_url' row (DEV, local) means no call.
SELECT cron.schedule(
  'journey-finalize',
  '*/15 * * * *',
  $$
  SELECT net.http_post(
    url := b.decrypted_secret || '/api/internal/jobs/journey-finalize',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-sync-secret', s.decrypted_secret),
    body := '{}'::jsonb
  )
  FROM vault.decrypted_secrets b, vault.decrypted_secrets s
  WHERE b.name = 'app_base_url' AND s.name = 'sync_secret'
    AND EXISTS (
      SELECT 1 FROM public.calendar_events e
      WHERE e.zoom_event_ref IS NOT NULL
        AND e.participation_settled_at IS NULL
        AND e.end_time < now() - interval '30 minutes'
        AND e.end_time > now() - interval '7 days'
    );
  $$
);
