-- ROLLBACK: DROP FUNCTION public.event_journey(uuid, uuid); DROP FUNCTION public.journey_rows(uuid);
--           DROP VIEW private.journey_rows_all (CREATE OR REPLACE cannot remove a column), then re-run the
--           view and journey_rows from 20261201000900_2612_feat_937_journey_rows_view.sql and event_journey
--           from 20261201000400_2612_feat_923_signal_health.sql, each with its REVOKE/GRANT;
--           then ALTER TABLE public.ticket_admissions DROP COLUMN join_interest_at;
-- ============================================================
-- [2607-DEV-593] A guest can tell their sharer they are interested in joining
--
-- After the event has started, a guest who came through a share link sees
-- "Interested in joining?" on the join page. Pressing it stamps
-- ticket_admissions.join_interest_at once and emails the sharer
-- (template share_guest_interested). Joining needs ABO verification through a
-- sponsor, so the portal's part is to put the guest in touch with the member
-- who invited them; nothing here changes a role.
--
-- join_interest_at is a signal beside the funnel, not a sixth stage: a guest
-- can ask without having reached "participated", and the five stages stay
-- what every screen counts. It is appended as the last column of the journey
-- view and of journey_rows / event_journey, so callers reading named fields
-- are unaffected.
--
-- Additive only: a nullable column, a view column appended at the end, and
-- two functions re-created in this one transaction with one extra column.
-- ============================================================

ALTER TABLE public.ticket_admissions ADD COLUMN IF NOT EXISTS join_interest_at timestamptz;
COMMENT ON COLUMN public.ticket_admissions.join_interest_at IS
  '2607-DEV-593: first time the guest pressed "Interested in joining?" on the join page; their sharer is emailed once.';

CREATE OR REPLACE VIEW private.journey_rows_all AS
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
    ev.threshold                                    AS r_threshold,
    a.join_interest_at                              AS r_interest_at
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
  CASE WHEN s.r_cancelled OR s.r_waitlisted THEN 0 ELSE s.r_entry_value END AS revenue_cents,
  s.r_interest_at                 AS join_interest_at
FROM staged s
LEFT JOIN public.event_share_links sl ON sl.id = s.r_share_link_id
LEFT JOIN public.profiles          sp ON sp.id = sl.profile_id;

REVOKE ALL ON private.journey_rows_all FROM PUBLIC, anon, authenticated;

-- The output columns change, so both functions are dropped and created again.
-- plpgsql bodies hold no dependency on each other.
DROP FUNCTION IF EXISTS public.event_journey(uuid, uuid);
DROP FUNCTION IF EXISTS public.journey_rows(uuid);

CREATE FUNCTION public.journey_rows(p_event_id uuid)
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
  participation_source text,
  join_interest_at     timestamptz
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
         j.participated_minutes, j.cancelled_at, j.stage, j.exit, j.participation_source, j.join_interest_at
  FROM private.journey_rows_all j
  WHERE j.event_id = p_event_id
  ORDER BY j.registered_at DESC;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.journey_rows(uuid) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.journey_rows(uuid) TO service_role;

CREATE FUNCTION public.event_journey(p_event_id uuid, p_viewer uuid)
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
  participation_source text,
  join_interest_at     timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_viewer      public.profiles%ROWTYPE;
  v_anchor_path ltree;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'event_journey is service_role only';
  END IF;

  SELECT * INTO v_viewer FROM public.profiles pr WHERE pr.id = p_viewer;
  IF NOT FOUND OR v_viewer.role = 'guest' THEN
    RETURN;
  END IF;

  SELECT tn.path INTO v_anchor_path
  FROM public.tree_nodes tn WHERE tn.profile_id = COALESCE(v_viewer.primary_profile_id, v_viewer.id);

  RETURN QUERY
  WITH scope AS (
    SELECT p_viewer AS pid
    UNION
    SELECT p.id
    FROM public.profiles p
    JOIN public.tree_nodes tn ON tn.profile_id = COALESCE(p.primary_profile_id, p.id)
    WHERE v_viewer.role IN ('core', 'admin')
      AND v_anchor_path IS NOT NULL
      AND tn.path <@ v_anchor_path
    UNION
    SELECT p.id
    FROM public.profiles p
    JOIN public.profiles up ON up.abo_number = p.upline_abo_number
    JOIN public.tree_nodes tn ON tn.profile_id = COALESCE(up.primary_profile_id, up.id)
    WHERE v_viewer.role IN ('core', 'admin')
      AND v_anchor_path IS NOT NULL
      AND p.abo_number IS NULL
      AND p.upline_abo_number IS NOT NULL
      AND p.role <> 'guest'
      AND tn.path <@ v_anchor_path
  )
  SELECT
    j.source, j.id, j.pass_id, j.name,
    -- A member's own address is admin-only.
    CASE WHEN j.profile_id IS NOT NULL AND v_viewer.role <> 'admin' THEN NULL ELSE j.email END,
    j.profile_id, j.is_member, j.mode, j.admitted_via, j.share_link_id, j.sharer_profile_id, j.sharer_name,
    j.registered_at, j.email_sent_at, j.email_delivered_at, j.email_bounced_at, j.join_clicked_at,
    j.in_meeting_at, j.left_at, j.participated_minutes, j.cancelled_at, j.stage, j.exit,
    j.participation_source, j.join_interest_at
  FROM public.journey_rows(p_event_id) j
  WHERE v_viewer.role = 'admin'
     OR j.profile_id IN (SELECT sc.pid FROM scope sc)
     -- NULL for an unattributed guest, so it falls out: admin-only (feat_709).
     OR j.sharer_profile_id IN (SELECT sc.pid FROM scope sc)
  ORDER BY j.registered_at DESC;
END;
$$;

COMMENT ON FUNCTION public.event_journey(uuid, uuid) IS
  'ADR-022: one row per person on an event, from ticket_admissions and legacy guest_registrations, with each signal, the stage reached (registered, email_received, clicked, in_meeting, participated), the exit (cancelled, revoked, zoom_failed, zoom_pending, no_email, email_unknown, waitlisted), where the minutes came from (report, webhook) and when the guest asked their sharer about joining (join_interest_at, 2607-DEV-593). Tiered by p_viewer; member emails admin-only. Service role only; p_viewer must be resolved server-side.';

REVOKE EXECUTE ON FUNCTION public.event_journey(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.event_journey(uuid, uuid) TO service_role;
