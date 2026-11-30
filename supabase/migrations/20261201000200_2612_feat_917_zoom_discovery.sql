-- 2612-DEV-917: Zoom webinars the portal has seen, so new ones reach an admin.
--
-- The daily zoom-import-sessions job and "Check Zoom now" list the account's
-- upcoming webinars and record each one here. Nothing is imported on its own:
-- the account may host webinars not meant for the portal. Needs attention reads
-- this table and never calls Zoom while a page loads.
--
-- Written only by the service role. Admins may read it (Pattern A helper).
--
-- ROLLBACK:
--   DROP TABLE public.zoom_webinar_discoveries;

CREATE TABLE public.zoom_webinar_discoveries (
  webinar_id text PRIMARY KEY CHECK (webinar_id ~ '^\d{9,12}$'),
  topic text NOT NULL,
  webinar_type integer NOT NULL,
  start_time timestamptz,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'ignored', 'imported', 'refused')),
  -- Why the import would refuse it: 'type', 'registration' or 'approval'.
  reason text CHECK (reason IN ('type', 'registration', 'approval')),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'refused') = (reason IS NOT NULL))
);

ALTER TABLE public.zoom_webinar_discoveries ENABLE ROW LEVEL SECURITY;

CREATE POLICY zoom_webinar_discoveries_admin_select ON public.zoom_webinar_discoveries
  FOR SELECT TO authenticated USING (is_admin());

REVOKE ALL ON public.zoom_webinar_discoveries FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.zoom_webinar_discoveries TO authenticated;
