-- ROLLBACK: DROP FUNCTION IF EXISTS public.event_journey(uuid, uuid);
-- ============================================================
-- [2611-DEV-896] event_journey: one read model for every registration
--
-- ADR-022 step 2. One row per person on an event, from BOTH registration
-- tables while the writers move to ticket admissions (step 4): every signal
-- timestamp, the stage reached and the exit taken, if any. The calendar
-- Registrations tab and My invites read this; nothing else derives a stage.
--
-- Stages, highest reached wins (FLOWS.md, event registration):
--   registered      the row exists
--   email_received  Resend email.delivered on the latest email for the row (1a)
--   clicked         the Join button was pressed (join_clicked_at, 1c). Legacy
--                   rows also count attended_at, which was a page-load stamp.
--   in_meeting      Zoom participant_joined, or a door check-in
--   participated    settled minutes reach the threshold (1b), or a door check-in
-- Exits, which keep the stage reached:
--   cancelled       admission revoked or pass void; legacy cancelled_at
--   revoked         legacy only: the share link was revoked before the guest
--                   confirmed (the rule lib/invites.ts applied in TypeScript)
--   zoom_failed     online admission still waiting for Zoom after the last try
--   zoom_pending    online admission still waiting for Zoom
--   no_email        only registered, and the latest email bounced or has no
--                   delivery confirmation 10 minutes after it was sent
--
-- Participation threshold: 15 minutes, or half the event when it is shorter
-- than 30 minutes.
--
-- Tiering is get_event_registrations_for_viewer's, extended to admissions:
-- admin sees all; core its inclusive LOS subtree (sign-ups, pass holders and
-- the guests they invited); member own rows and own guests; guest nothing.
-- Member emails are shown to admins only. Unattributed guests stay admin-only.
--
-- Additive: a new function. get_event_registrations_for_viewer stays until
-- the cleanup step drops it with guest_registrations.
-- ============================================================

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
  v_threshold   integer := 15;
  v_minutes     numeric;
BEGIN
  -- Service role only. IS DISTINCT FROM: auth.role() is NULL without JWT
  -- claims and `NULL <> 'service_role'` would let the call through (#764).
  -- p_viewer is resolved server-side from Clerk, never read from a request.
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'event_journey is service_role only';
  END IF;

  -- `pr.` alias: RETURNS TABLE names (id, email, ...) are plpgsql variables.
  SELECT * INTO v_viewer FROM public.profiles pr WHERE pr.id = p_viewer;
  IF NOT FOUND OR v_viewer.role = 'guest' THEN
    RETURN;
  END IF;

  -- ADR-016: a co-owner borrows the primary's tree node.
  SELECT tn.path INTO v_anchor_path
  FROM public.tree_nodes tn WHERE tn.profile_id = COALESCE(v_viewer.primary_profile_id, v_viewer.id);

  SELECT EXTRACT(EPOCH FROM (ce.end_time - ce.start_time)) / 60 INTO v_minutes
  FROM public.calendar_events ce WHERE ce.id = p_event_id;
  IF v_minutes IS NOT NULL AND v_minutes > 0 AND v_minutes < 30 THEN
    v_threshold := CEIL(v_minutes / 2);
  END IF;

  RETURN QUERY
  WITH scope AS (
    -- Same three branches as get_event_registrations_for_viewer (feat_709).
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
  ),
  raw AS (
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
    -- A member's own address is admin-only; a guest's stays visible to whoever
    -- may see the row (their sharer), as before.
    CASE WHEN s.r_profile_id IS NOT NULL AND v_viewer.role <> 'admin' THEN NULL ELSE s.r_email END,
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
  WHERE v_viewer.role = 'admin'
     OR s.r_profile_id IN (SELECT sc.pid FROM scope sc)
     -- NULL for an unattributed guest, so it falls out: admin-only (feat_709).
     OR sl.profile_id IN (SELECT sc.pid FROM scope sc)
  ORDER BY s.r_registered_at DESC;
END;
$$;

COMMENT ON FUNCTION public.event_journey(uuid, uuid) IS
  'ADR-022: one row per person on an event, from ticket_admissions and legacy guest_registrations, with each signal, the stage reached (registered, email_received, clicked, in_meeting, participated) and the exit (cancelled, revoked, zoom_failed, zoom_pending, no_email). Tiered by p_viewer like get_event_registrations_for_viewer; member emails admin-only. Service role only; p_viewer must be resolved server-side.';

REVOKE EXECUTE ON FUNCTION public.event_journey(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.event_journey(uuid, uuid) TO service_role;
