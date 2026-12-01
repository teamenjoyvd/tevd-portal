-- ROLLBACK: re-run journey_rows from 20261201000700_2612_feat_934_freeze_guest_registrations.sql;
--           DROP VIEW IF EXISTS private.journey_rows_all;
-- ============================================================
-- [2612-DEV-937] One stage definition for every event (ADR-022 §7a, roadmap R7a)
--
-- journey_rows computed stages for one event at a time; stats (R9) and the
-- hub export (R8) need the same rows for many events. The logic moves into
-- the view private.journey_rows_all, and journey_rows(p_event_id) becomes a
-- filter over it with the same signature, guard and columns, so event_journey
-- and every screen are unchanged.
--
-- The view also carries what a place earned (decision 01.12): an order's net
-- (total less refunds, paid orders only) spread evenly over every entry it
-- bought. A pack of 4 used twice earns 2 x price/4 now; the other half is
-- prepaid until used. A cancelled place, a comp pass and a free place earn 0.
--
-- Security: a plain view runs with its owner's rights and skips RLS, so it is
-- in the private schema (not served by the Supabase API) and revoked from
-- every client role. Only the guarded SECURITY DEFINER functions read it.
-- ============================================================

CREATE VIEW private.journey_rows_all AS
WITH ev AS (
  SELECT ce.id,
         CASE WHEN EXTRACT(EPOCH FROM (ce.end_time - ce.start_time)) / 60 > 0
               AND EXTRACT(EPOCH FROM (ce.end_time - ce.start_time)) / 60 < 30
              THEN CEIL(EXTRACT(EPOCH FROM (ce.end_time - ce.start_time)) / 60 / 2)::integer
              ELSE 15 END AS threshold
  FROM public.calendar_events ce
),
order_entries AS (
  SELECT p.order_id, SUM(p.entries_total) AS entries
  FROM public.ticket_passes p
  WHERE p.order_id IS NOT NULL
  GROUP BY p.order_id
),
raw AS (
  SELECT
    a.event_id                                      AS r_event_id,
    a.id                                            AS r_id,
    a.pass_id                                       AS r_pass_id,
    a.attendee_name                                 AS r_name,
    COALESCE(a.attendee_email, tp.holder_email)     AS r_email,
    tp.holder_profile_id                            AS r_profile_id,
    a.mode                                          AS r_mode,
    a.admitted_via                                  AS r_admitted_via,
    COALESCE(a.share_link_id, o.share_link_id)      AS r_share_link_id,
    a.created_at                                    AS r_registered_at,
    COALESCE(m.created_at, tp.email_sent_at)        AS r_sent_at,
    m.delivered_at                                  AS r_delivered_at,
    m.bounced_at                                    AS r_bounced_at,
    a.join_clicked_at                               AS r_clicked_at,
    COALESCE(a.attended_online_at, a.checked_in_at) AS r_in_meeting_at,
    a.zoom_left_at                                  AS r_left_at,
    a.participated_minutes                          AS r_minutes,
    a.participation_source                          AS r_minutes_source,
    a.checked_in_at IS NOT NULL                     AS r_checked_in,
    a.cancelled_at                                  AS r_cancelled_at,
    (a.status = 'revoked' OR tp.status = 'void')    AS r_cancelled,
    CASE WHEN a.status = 'pending_zoom'
         THEN CASE WHEN a.zoom_attempts >= 2 THEN 'zoom_failed' ELSE 'zoom_pending' END
    END                                             AS r_zoom_exit,
    a.status = 'waitlisted'                         AS r_waitlisted,
    o.id                                            AS r_order_id,
    CASE WHEN o.status = 'paid' AND oe.entries > 0
         THEN ROUND((o.total_cents - o.refunded_cents)::numeric / oe.entries, 2)
         ELSE 0 END                                 AS r_entry_value,
    ev.threshold                                    AS r_threshold
  FROM public.ticket_admissions a
  JOIN public.ticket_passes tp ON tp.id = a.pass_id
  JOIN ev ON ev.id = a.event_id
  LEFT JOIN public.ticket_orders o ON o.id = tp.order_id
  LEFT JOIN order_entries oe ON oe.order_id = o.id
  LEFT JOIN LATERAL (
    SELECT l.created_at, l.delivered_at, l.bounced_at
    FROM public.notification_delivery_log l
    WHERE l.admission_id = a.id
    ORDER BY l.created_at DESC
    LIMIT 1
  ) m ON true
),
staged AS (
  SELECT r.*,
    CASE
      WHEN r.r_checked_in OR r.r_minutes >= r.r_threshold THEN 'participated'
      WHEN r.r_in_meeting_at IS NOT NULL THEN 'in_meeting'
      WHEN r.r_clicked_at    IS NOT NULL THEN 'clicked'
      WHEN r.r_delivered_at  IS NOT NULL THEN 'email_received'
      ELSE 'registered'
    END AS r_stage
  FROM raw r
)
SELECT
  s.r_event_id                    AS event_id,
  'admission'::text               AS source,
  s.r_id                          AS id,
  s.r_pass_id                     AS pass_id,
  s.r_name                        AS name,
  s.r_email                       AS email,
  s.r_profile_id                  AS profile_id,
  s.r_profile_id IS NOT NULL      AS is_member,
  s.r_mode                        AS mode,
  s.r_admitted_via                AS admitted_via,
  s.r_share_link_id               AS share_link_id,
  sl.profile_id                   AS sharer_profile_id,
  NULLIF(TRIM(COALESCE(sp.first_name, '') || ' ' || COALESCE(sp.last_name, '')), '') AS sharer_name,
  s.r_registered_at               AS registered_at,
  s.r_sent_at                     AS email_sent_at,
  s.r_delivered_at                AS email_delivered_at,
  s.r_bounced_at                  AS email_bounced_at,
  s.r_clicked_at                  AS join_clicked_at,
  s.r_in_meeting_at               AS in_meeting_at,
  s.r_left_at                     AS left_at,
  s.r_minutes                     AS participated_minutes,
  s.r_cancelled_at                AS cancelled_at,
  s.r_stage                       AS stage,
  CASE
    WHEN s.r_cancelled THEN 'cancelled'
    WHEN s.r_waitlisted THEN 'waitlisted'
    WHEN s.r_zoom_exit IS NOT NULL AND s.r_stage IN ('registered', 'email_received') THEN s.r_zoom_exit
    WHEN s.r_stage = 'registered' AND s.r_bounced_at IS NOT NULL THEN 'no_email'
    WHEN s.r_stage = 'registered' AND s.r_sent_at < now() - interval '10 minutes'
      THEN CASE WHEN public.email_tracking_ok() THEN 'no_email' ELSE 'email_unknown' END
  END                             AS exit,
  s.r_minutes_source              AS participation_source,
  s.r_order_id                    AS order_id,
  CASE WHEN s.r_cancelled OR s.r_waitlisted THEN 0 ELSE s.r_entry_value END AS revenue_cents
FROM staged s
LEFT JOIN public.event_share_links sl ON sl.id = s.r_share_link_id
LEFT JOIN public.profiles          sp ON sp.id = sl.profile_id;

REVOKE ALL ON private.journey_rows_all FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.journey_rows(p_event_id uuid)
RETURNS TABLE(
  source               text,
  id                   uuid,
  pass_id              uuid,
  name                 text,
  email                text,
  profile_id           uuid,
  is_member            boolean,
  mode                 text,
  admitted_via         text,
  share_link_id        uuid,
  sharer_profile_id    uuid,
  sharer_name          text,
  registered_at        timestamptz,
  email_sent_at        timestamptz,
  email_delivered_at   timestamptz,
  email_bounced_at     timestamptz,
  join_clicked_at      timestamptz,
  in_meeting_at        timestamptz,
  left_at              timestamptz,
  participated_minutes integer,
  cancelled_at         timestamptz,
  stage                text,
  exit                 text,
  participation_source text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'journey_rows is service_role only';
  END IF;
  RETURN QUERY
  SELECT j.source, j.id, j.pass_id, j.name, j.email, j.profile_id, j.is_member, j.mode, j.admitted_via,
         j.share_link_id, j.sharer_profile_id, j.sharer_name, j.registered_at, j.email_sent_at,
         j.email_delivered_at, j.email_bounced_at, j.join_clicked_at, j.in_meeting_at, j.left_at,
         j.participated_minutes, j.cancelled_at, j.stage, j.exit, j.participation_source
  FROM private.journey_rows_all j
  WHERE j.event_id = p_event_id
  ORDER BY j.registered_at DESC;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.journey_rows(uuid) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.journey_rows(uuid) TO service_role;
