-- 2611-DEV-885 (epic #883, ADR-022 step 1c)
-- Share-link credit on the ticket path, and a "clicked join" stamp written only
-- by the Join button (never by loading the join page).
--
-- Additive only: nullable columns, no backfill, no constraint on existing rows.
--
-- ROLLBACK:
--   ALTER TABLE public.ticket_admissions   DROP COLUMN IF EXISTS share_link_id, DROP COLUMN IF EXISTS join_clicked_at;
--   ALTER TABLE public.ticket_orders       DROP COLUMN IF EXISTS share_link_id;
--   ALTER TABLE public.guest_registrations DROP COLUMN IF EXISTS join_clicked_at;

ALTER TABLE public.ticket_admissions
  ADD COLUMN IF NOT EXISTS share_link_id uuid REFERENCES public.event_share_links(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS join_clicked_at timestamptz;

ALTER TABLE public.ticket_orders
  ADD COLUMN IF NOT EXISTS share_link_id uuid REFERENCES public.event_share_links(id) ON DELETE SET NULL;

ALTER TABLE public.guest_registrations
  ADD COLUMN IF NOT EXISTS join_clicked_at timestamptz;

CREATE INDEX IF NOT EXISTS ticket_admissions_share_link_id_idx ON public.ticket_admissions (share_link_id) WHERE share_link_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ticket_orders_share_link_id_idx ON public.ticket_orders (share_link_id) WHERE share_link_id IS NOT NULL;

COMMENT ON COLUMN public.ticket_admissions.share_link_id IS 'First share link that brought this person (ADR-022). Never overwritten.';
COMMENT ON COLUMN public.ticket_admissions.join_clicked_at IS 'First press of the Join button (ADR-022 stage 4). Page loads never write it.';
COMMENT ON COLUMN public.ticket_orders.share_link_id IS 'Share link the buyer arrived through (ADR-022).';
COMMENT ON COLUMN public.guest_registrations.join_clicked_at IS 'First press of the Join button (ADR-022 stage 4). Page loads never write it.';
