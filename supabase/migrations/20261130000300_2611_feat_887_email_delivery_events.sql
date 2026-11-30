-- 2611-DEV-887 (epic #883, ADR-022 step 1a)
-- "Email received" for the invite journey: Resend's delivery events land on the
-- log row we already write per email, and the row names the person it was for.
--
-- Additive only: nullable columns, no backfill.
--
-- ROLLBACK:
--   DROP INDEX IF EXISTS public.notification_delivery_log_resend_id_idx;
--   DROP INDEX IF EXISTS public.notification_delivery_log_admission_id_idx;
--   DROP INDEX IF EXISTS public.notification_delivery_log_registration_id_idx;
--   ALTER TABLE public.notification_delivery_log
--     DROP COLUMN IF EXISTS delivered_at, DROP COLUMN IF EXISTS bounced_at,
--     DROP COLUMN IF EXISTS admission_id, DROP COLUMN IF EXISTS registration_id;

ALTER TABLE public.notification_delivery_log
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz,
  ADD COLUMN IF NOT EXISTS bounced_at timestamptz,
  ADD COLUMN IF NOT EXISTS admission_id uuid REFERENCES public.ticket_admissions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS registration_id uuid REFERENCES public.guest_registrations(id) ON DELETE SET NULL;

-- The webhook finds its row by Resend's id.
CREATE INDEX IF NOT EXISTS notification_delivery_log_resend_id_idx
  ON public.notification_delivery_log (resend_id) WHERE resend_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS notification_delivery_log_admission_id_idx
  ON public.notification_delivery_log (admission_id) WHERE admission_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS notification_delivery_log_registration_id_idx
  ON public.notification_delivery_log (registration_id) WHERE registration_id IS NOT NULL;

COMMENT ON COLUMN public.notification_delivery_log.delivered_at IS 'First Resend email.delivered event (ADR-022 stage 3).';
COMMENT ON COLUMN public.notification_delivery_log.bounced_at IS 'First Resend email.bounced or email.complained event (ADR-022 side exit).';
COMMENT ON COLUMN public.notification_delivery_log.admission_id IS 'The ticket admission this email was for, when it was for one.';
COMMENT ON COLUMN public.notification_delivery_log.registration_id IS 'The legacy guest registration this email was for. Dropped with guest_registrations (ADR-022).';
