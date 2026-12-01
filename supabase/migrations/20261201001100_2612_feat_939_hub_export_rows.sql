-- ROLLBACK: DROP FUNCTION IF EXISTS public.hub_export_rows(uuid);
-- ============================================================
-- [2612-DEV-939] The event hub's CSV export (plan section 8, roadmap R8)
--
-- One row per person on an event, read from private.journey_rows_all (the
-- same stages and revenue as every screen and the stats) plus what only an
-- export needs: the product, the order's total and refund, the check-in, and
-- who cancelled. service_role only, like journey_rows; the route checks the
-- caller is an admin before it calls this.
-- ============================================================

CREATE OR REPLACE FUNCTION public.hub_export_rows(p_event_id uuid)
RETURNS TABLE(
  id                   uuid,
  name                 text,
  email                text,
  is_member            boolean,
  mode                 text,
  admitted_via         text,
  share_link_id        uuid,
  sharer_name          text,
  product_kind         text,
  revenue_cents        numeric,
  order_id             uuid,
  order_total_cents    integer,
  refunded_cents       integer,
  refunded_at          timestamptz,
  registered_at        timestamptz,
  email_delivered_at   timestamptz,
  email_bounced_at     timestamptz,
  join_clicked_at      timestamptz,
  in_meeting_at        timestamptz,
  participated_minutes integer,
  participation_source text,
  stage                text,
  exit                 text,
  checked_in_at        timestamptz,
  cancelled_at         timestamptz,
  cancelled_by_name    text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'hub_export_rows is service_role only';
  END IF;
  RETURN QUERY
  SELECT j.id, j.name, j.email, j.is_member, j.mode, j.admitted_via, j.share_link_id, j.sharer_name,
         pr.kind, j.revenue_cents, j.order_id, o.total_cents, o.refunded_cents, o.refunded_at,
         j.registered_at, j.email_delivered_at, j.email_bounced_at, j.join_clicked_at, j.in_meeting_at,
         j.participated_minutes, j.participation_source, j.stage, j.exit,
         a.checked_in_at, j.cancelled_at,
         NULLIF(TRIM(COALESCE(cp.first_name, '') || ' ' || COALESCE(cp.last_name, '')), '')
  FROM private.journey_rows_all j
  JOIN public.ticket_admissions a ON a.id = j.id
  JOIN public.ticket_passes tp ON tp.id = a.pass_id
  JOIN public.ticket_products pr ON pr.id = tp.product_id
  LEFT JOIN public.ticket_orders o ON o.id = j.order_id
  LEFT JOIN public.profiles cp ON cp.id = a.cancelled_by
  WHERE j.event_id = p_event_id
  ORDER BY j.registered_at;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.hub_export_rows(uuid) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.hub_export_rows(uuid) TO service_role;
