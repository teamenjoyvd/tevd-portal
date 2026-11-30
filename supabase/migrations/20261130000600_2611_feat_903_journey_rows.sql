-- ROLLBACK: DROP FUNCTION IF EXISTS public.journey_rows(uuid); then re-run
--           20261130000500_2611_feat_896_event_journey.sql to restore event_journey.
-- ============================================================
-- [2611-DEV-903] journey_rows: the unfiltered core of event_journey
--
-- The attendee's own join page needs their stage without a viewer profile
-- (a guest has none). So the stage logic moves into journey_rows(event): every
-- person on the event, every signal, the stage and the exit, no tiering and
-- no masking. event_journey keeps its signature and its rules and now reads
-- journey_rows, so the stage is still defined once.
--
-- Service role only, like event_journey. Rules and stages: see
-- 20261130000500_2611_feat_896_event_journey.sql and FLOWS.md.
-- ============================================================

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
  exit                 text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_threshold integer := 15;
  v_minutes   numeric;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'journey_rows is service_role only';
  END IF;

  SELECT EXTRACT(EPOCH FROM (ce.end_time - ce.start_time)) / 60 INTO v_minutes
  FROM public.calendar_events ce WHERE ce.id = p_event_id;
  IF v_minutes IS NOT NULL AND v_minutes > 0 AND v_minutes < 30 THEN
    v_threshold := CEIL(v_minutes / 2);
  END IF;

  RETURN QUERY
  WITH raw AS (
    SELECT
      'admission'::text                               AS r_source,
      a.id                                            AS r_id,
      a.pass_id                                       AS r_pass_id,
      a.attendee_name                                 AS r_name,
      COALESCE(a.attendee_email, tp.holder_email)     AS r_email,
      tp.holder_profile_id                            AS r_profile_id,
      a.mode                                          AS r_mode,
      a.admitted_via                                  AS r_admitted_via,
      -- The paid path credits the order, not the admission (1e).
      COALESCE(a.share_link_id, o.share_link_id)      AS r_share_link_id,
      a.created_at                                    AS r_registered_at,
      COALESCE(m.created_at, tp.email_sent_at)        AS r_sent_at,
      m.delivered_at                                  AS r_delivered_at,
      m.bounced_at                                    AS r_bounced_at,
      a.join_clicked_at                               AS r_clicked_at,
      COALESCE(a.attended_online_at, a.checked_in_at) AS r_in_meeting_at,
      a.zoom_left_at                                  AS r_left_at,
      a.participated_minutes                          AS r_minutes,
      a.checked_in_at IS NOT NULL                     AS r_checked_in,
      -- Admissions record no cancellation time until step 4a adds one.
      NULL::timestamptz                               AS r_cancelled_at,
      (a.status = 'revoked' OR tp.status = 'void')    AS r_cancelled,
      false                                           AS r_link_revoked_unconfirmed,
      CASE WHEN a.status = 'pending_zoom'
           THEN CASE WHEN a.zoom_attempts >= 2 THEN 'zoom_failed' ELSE 'zoom_pending' END
      END                                             AS r_zoom_exit
    FROM public.ticket_admissions a
    JOIN public.ticket_passes tp ON tp.id = a.pass_id
    LEFT JOIN public.ticket_orders o ON o.id = tp.order_id
    LEFT JOIN LATERAL (
      SELECT l.created_at, l.delivered_at, l.bounced_at
      FROM public.notification_delivery_log l
      WHERE l.admission_id = a.id
      ORDER BY l.created_at DESC
      LIMIT 1
    ) m ON true
    WHERE a.event_id = p_event_id

    UNION ALL

    SELECT
      'registration'::text,
      gr.id,
      NULL::uuid,
      gr.name,
      gr.email,
      gr.profile_id,
      NULL::text,
      CASE WHEN gr.profile_id IS NULL THEN 'share' ELSE 'member' END,
      gr.share_link_id,
      gr.created_at,
      m.created_at,
      m.delivered_at,
      m.bounced_at,
      COALESCE(gr.join_clicked_at, gr.attended_at),
      NULL::timestamptz,
      NULL::timestamptz,
      NULL::integer,
      false,
      gr.cancelled_at,
      gr.cancelled_at IS NOT NULL,
      (gr.status = 'pending' AND gr.attended_at IS NULL AND gr.join_clicked_at IS NULL
       AND sl0.revoked_at IS NOT NULL),
      NULL::text
    FROM public.guest_registrations gr
    LEFT JOIN public.event_share_links sl0 ON sl0.id = gr.share_link_id
    LEFT JOIN LATERAL (
      SELECT l.created_at, l.delivered_at, l.bounced_at
      FROM public.notification_delivery_log l
      WHERE l.registration_id = gr.id
      ORDER BY l.created_at DESC
      LIMIT 1
    ) m ON true
    WHERE gr.event_id = p_event_id
  ),
  staged AS (
    SELECT r.*,
      CASE
        WHEN r.r_checked_in OR r.r_minutes >= v_threshold THEN 'participated'
        WHEN r.r_in_meeting_at IS NOT NULL THEN 'in_meeting'
        WHEN r.r_clicked_at    IS NOT NULL THEN 'clicked'
        WHEN r.r_delivered_at  IS NOT NULL THEN 'email_received'
        ELSE 'registered'
      END AS r_stage
    FROM raw r
  )
  SELECT
    s.r_source,
    s.r_id,
    s.r_pass_id,
    s.r_name,
    s.r_email,
    s.r_profile_id,
    s.r_profile_id IS NOT NULL,
    s.r_mode,
    s.r_admitted_via,
    s.r_share_link_id,
    sl.profile_id,
    NULLIF(TRIM(COALESCE(sp.first_name, '') || ' ' || COALESCE(sp.last_name, '')), ''),
    s.r_registered_at,
    s.r_sent_at,
    s.r_delivered_at,
    s.r_bounced_at,
    s.r_clicked_at,
    s.r_in_meeting_at,
    s.r_left_at,
    s.r_minutes,
    s.r_cancelled_at,
    s.r_stage,
    CASE
      WHEN s.r_cancelled THEN 'cancelled'
      WHEN s.r_link_revoked_unconfirmed THEN 'revoked'
      WHEN s.r_zoom_exit IS NOT NULL AND s.r_stage IN ('registered', 'email_received') THEN s.r_zoom_exit
      WHEN s.r_stage = 'registered'
       AND (s.r_bounced_at IS NOT NULL OR s.r_sent_at < now() - interval '10 minutes') THEN 'no_email'
    END
  FROM staged s
  LEFT JOIN public.event_share_links sl ON sl.id = s.r_share_link_id
  LEFT JOIN public.profiles          sp ON sp.id = sl.profile_id
  ORDER BY s.r_registered_at DESC;
END;
$$;

COMMENT ON FUNCTION public.journey_rows(uuid) IS
  'ADR-022: every person on an event with each signal, stage and exit, unfiltered and unmasked. Service role only. Viewers read event_journey, which applies tiering and masking on top; the attendee join page reads one row by id.';

REVOKE EXECUTE ON FUNCTION public.journey_rows(uuid) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.journey_rows(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.event_journey(p_event_id uuid, p_viewer uuid)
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
  exit                 text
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
    j.in_meeting_at, j.left_at, j.participated_minutes, j.cancelled_at, j.stage, j.exit
  FROM public.journey_rows(p_event_id) j
  WHERE v_viewer.role = 'admin'
     OR j.profile_id IN (SELECT sc.pid FROM scope sc)
     -- NULL for an unattributed guest, so it falls out: admin-only (feat_709).
     OR j.sharer_profile_id IN (SELECT sc.pid FROM scope sc)
  ORDER BY j.registered_at DESC;
END;
$$;
