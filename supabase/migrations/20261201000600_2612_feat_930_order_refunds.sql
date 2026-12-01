-- ROLLBACK: ALTER TABLE public.ticket_orders DROP CONSTRAINT IF EXISTS ticket_orders_refunded_cents_check;
--           ALTER TABLE public.ticket_orders DROP COLUMN IF EXISTS refunded_at;
--           ALTER TABLE public.ticket_orders DROP COLUMN IF EXISTS refunded_cents;
-- ============================================================
-- [2612-DEV-930] Refunds are recorded on the order (ADR-022 step 7e)
--
-- charge.refunded voided a fully refunded order's passes and only alerted on a
-- partial one, so nothing said how much money went back. Revenue per event and
-- series (hub CSV, /admin/stats) is net of these.
--
-- refunded_cents is Stripe's cumulative charge.amount_refunded, so a replayed
-- or late event never lowers it (the webhook only writes a larger value).
-- Additive and defaulted: the deployed code neither reads nor writes it.
-- ============================================================

ALTER TABLE public.ticket_orders
  ADD COLUMN refunded_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN refunded_at timestamptz;

ALTER TABLE public.ticket_orders
  ADD CONSTRAINT ticket_orders_refunded_cents_check
  CHECK (refunded_cents >= 0 AND refunded_cents <= total_cents);

COMMENT ON COLUMN public.ticket_orders.refunded_cents IS
  'Money returned through Stripe, cumulative (charge.amount_refunded). Equal to total_cents for a full refund. 2612-DEV-930.';
COMMENT ON COLUMN public.ticket_orders.refunded_at IS
  'When the latest refund was recorded. NULL: never refunded.';
