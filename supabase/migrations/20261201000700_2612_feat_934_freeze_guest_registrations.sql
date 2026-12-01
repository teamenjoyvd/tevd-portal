-- ROLLBACK: DROP TRIGGER IF EXISTS trg_00_guest_registrations_frozen ON public.guest_registrations;
--           DROP FUNCTION IF EXISTS public.guest_registrations_frozen();
--           re-run journey_rows from 20261201000500_2612_feat_926_writers_to_admissions.sql.
-- ============================================================
-- [2612-DEV-934] guest_registrations is frozen (ADR-022 step 4f, roadmap R6)
--
-- Every registration has been a ticket admission since 2612-DEV-926, which is
-- live. Old registrations are discarded (decision 30.11: no current events,
-- no backfill). From here:
--   * any INSERT or UPDATE on guest_registrations is refused, so a write path
--     that was missed fails loudly instead of making a place nobody sees.
--     DELETE stays allowed: deleting an event, and test cleanup. The table is
--     dropped in R10, after the owner's OK.
--   * journey_rows reads admissions only (its UNION over the old table goes).
--     Same signature and columns; event_journey and every screen are unchanged.
-- Backward-compatible with the deployed code: since 926 nothing it runs for a
-- new registration writes the old table. The old join page still stamps a
-- magic-link row it can find, and that write now fails; the page logs it and
-- carries on, and this PR removes that branch.
-- ============================================================

CREATE FUNCTION public.guest_registrations_frozen()
RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'guest_registrations is frozen: registrations are ticket admissions (2612-DEV-934)'
    USING ERRCODE = 'GR934';
END $$;

-- Named to sort first: BEFORE triggers fire in name order, so the freeze
-- answers before the old capacity trigger (P0718) can.
CREATE TRIGGER trg_00_guest_registrations_frozen
  BEFORE INSERT OR UPDATE ON public.guest_registrations
  FOR EACH ROW EXECUTE FUNCTION public.guest_registrations_frozen();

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
DECLARE
  v_threshold integer := 15;
  v_minutes   numeric;
  v_email_ok  boolean := public.email_tracking_ok();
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
      a.participation_source                          AS r_minutes_source,
      a.checked_in_at IS NOT NULL                     AS r_checked_in,
      a.cancelled_at                                  AS r_cancelled_at,
      (a.status = 'revoked' OR tp.status = 'void')    AS r_cancelled,
      CASE WHEN a.status = 'pending_zoom'
           THEN CASE WHEN a.zoom_attempts >= 2 THEN 'zoom_failed' ELSE 'zoom_pending' END
      END                                             AS r_zoom_exit,
      a.status = 'waitlisted'                         AS r_waitlisted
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
      WHEN s.r_waitlisted THEN 'waitlisted'
      WHEN s.r_zoom_exit IS NOT NULL AND s.r_stage IN ('registered', 'email_received') THEN s.r_zoom_exit
      WHEN s.r_stage = 'registered' AND s.r_bounced_at IS NOT NULL THEN 'no_email'
      WHEN s.r_stage = 'registered' AND s.r_sent_at < now() - interval '10 minutes'
        THEN CASE WHEN v_email_ok THEN 'no_email' ELSE 'email_unknown' END
    END,
    s.r_minutes_source
  FROM staged s
  LEFT JOIN public.event_share_links sl ON sl.id = s.r_share_link_id
  LEFT JOIN public.profiles          sp ON sp.id = sl.profile_id
  ORDER BY s.r_registered_at DESC;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.journey_rows(uuid) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.journey_rows(uuid) TO service_role;
