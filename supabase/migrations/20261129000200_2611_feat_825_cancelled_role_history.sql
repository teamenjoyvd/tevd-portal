-- 2611-DEV-825: role history leaves out cancelled events.
-- A cancelled event's approved roles stay on the request rows (they are the
-- record of who was booked), but the event never happened, so neither the
-- per-event history nor the per-member counts include it. Same columns in the
-- same order, so CREATE OR REPLACE is enough. Grants carry over; the REVOKE is
-- repeated from 20260707120300 so a re-created view never reopens to anon.

CREATE OR REPLACE VIEW public.v_roles_history AS
SELECT
  e.id AS event_id,
  e.title,
  e.start_time,
  e.end_time,
  COALESCE(
    (
      SELECT p.first_name || ' ' || p.last_name
      FROM public.event_role_requests r
      JOIN public.profiles p ON p.id = r.profile_id
      WHERE r.event_id = e.id AND r.role_label = 'HOST' AND r.status = 'approved'
      LIMIT 1
    ),
    ''
  ) AS host_name,
  COALESCE(
    (
      SELECT p.first_name || ' ' || p.last_name
      FROM public.event_role_requests r
      JOIN public.profiles p ON p.id = r.profile_id
      WHERE r.event_id = e.id AND r.role_label = 'SPEAKER' AND r.status = 'approved'
      LIMIT 1
    ),
    ''
  ) AS speaker_name,
  COALESCE(
    (
      SELECT p.first_name || ' ' || p.last_name
      FROM public.event_role_requests r
      JOIN public.profiles p ON p.id = r.profile_id
      WHERE r.event_id = e.id AND r.role_label = 'PRODUCTS' AND r.status = 'approved'
      LIMIT 1
    ),
    ''
  ) AS products_name,
  e.description
FROM public.calendar_events e
WHERE e.cancelled_at IS NULL
  AND EXISTS (
    SELECT 1 FROM public.event_role_slots s WHERE s.event_id = e.id
  );

CREATE OR REPLACE VIEW public.member_roles_history AS
SELECT p.id AS profile_id, p.first_name, p.last_name,
  COALESCE(count(CASE WHEN r.role_label = 'HOST' THEN 1 ELSE NULL END), 0)::integer AS host_count,
  COALESCE(count(CASE WHEN r.role_label = 'SPEAKER' THEN 1 ELSE NULL END), 0)::integer AS speaker_count,
  COALESCE(count(CASE WHEN r.role_label = 'PRODUCTS' THEN 1 ELSE NULL END), 0)::integer AS products_count,
  COALESCE(count(r.id), 0)::integer AS total_count
FROM public.profiles p
JOIN public.event_role_requests r ON p.id = r.profile_id AND r.status = 'approved'
JOIN public.calendar_events e ON e.id = r.event_id AND e.cancelled_at IS NULL
GROUP BY p.id, p.first_name, p.last_name;

REVOKE SELECT ON public.v_roles_history FROM PUBLIC, anon, authenticated;
REVOKE SELECT ON public.member_roles_history FROM PUBLIC, anon, authenticated;

-- ROLLBACK:
-- CREATE OR REPLACE VIEW public.v_roles_history AS
-- SELECT
--   e.id AS event_id,
--   e.title,
--   e.start_time,
--   e.end_time,
--   COALESCE(
--     (
--       SELECT p.first_name || ' ' || p.last_name
--       FROM public.event_role_requests r
--       JOIN public.profiles p ON p.id = r.profile_id
--       WHERE r.event_id = e.id AND r.role_label = 'HOST' AND r.status = 'approved'
--       LIMIT 1
--     ),
--     ''
--   ) AS host_name,
--   COALESCE(
--     (
--       SELECT p.first_name || ' ' || p.last_name
--       FROM public.event_role_requests r
--       JOIN public.profiles p ON p.id = r.profile_id
--       WHERE r.event_id = e.id AND r.role_label = 'SPEAKER' AND r.status = 'approved'
--       LIMIT 1
--     ),
--     ''
--   ) AS speaker_name,
--   COALESCE(
--     (
--       SELECT p.first_name || ' ' || p.last_name
--       FROM public.event_role_requests r
--       JOIN public.profiles p ON p.id = r.profile_id
--       WHERE r.event_id = e.id AND r.role_label = 'PRODUCTS' AND r.status = 'approved'
--       LIMIT 1
--     ),
--     ''
--   ) AS products_name,
--   e.description
-- FROM public.calendar_events e
-- WHERE EXISTS (
--   SELECT 1 FROM public.event_role_slots s WHERE s.event_id = e.id
-- );
-- CREATE OR REPLACE VIEW public.member_roles_history AS
-- SELECT p.id AS profile_id, p.first_name, p.last_name,
--   COALESCE(count(CASE WHEN r.role_label = 'HOST' THEN 1 ELSE NULL END), 0)::integer AS host_count,
--   COALESCE(count(CASE WHEN r.role_label = 'SPEAKER' THEN 1 ELSE NULL END), 0)::integer AS speaker_count,
--   COALESCE(count(CASE WHEN r.role_label = 'PRODUCTS' THEN 1 ELSE NULL END), 0)::integer AS products_count,
--   COALESCE(count(r.id), 0)::integer AS total_count
-- FROM public.profiles p
-- JOIN public.event_role_requests r ON p.id = r.profile_id AND r.status = 'approved'
-- GROUP BY p.id, p.first_name, p.last_name;
-- REVOKE SELECT ON public.v_roles_history FROM PUBLIC, anon, authenticated;
-- REVOKE SELECT ON public.member_roles_history FROM PUBLIC, anon, authenticated;
