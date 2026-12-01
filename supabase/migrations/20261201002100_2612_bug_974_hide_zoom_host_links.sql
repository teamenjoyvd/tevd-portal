-- [2612-DEV-974] Zoom host start links are never shown.
-- Zoom's calendar integration writes the host start link
-- (https://<host>/s/<webinar id>?pwd=…) into the Google entry, and the Google
-- sync copied it into location, description and meeting_url, where every
-- viewer saw it. The sync now stores the attendee link
-- https://<host>/j/<webinar id> instead (supabase/functions/sync-google-calendar,
-- hideHostLinks); this rewrites the rows stored before that, the same way.
-- No trigger watches these columns, and guest change notices are sent only by
-- admin edits, so nobody is emailed.
--
-- ROLLBACK: none needed and none possible. The old links were host links that
-- must not be shown; the rewrite keeps the webinar id, so nothing is lost.

UPDATE calendar_events
SET
  location    = regexp_replace(location,    'https?://((([a-z0-9-]+\.)*)(zoom\.us|zoomgov\.com))/s/([0-9]{9,12})[^[:space:]"''<>]*', 'https://\1/j/\5', 'gi'),
  description = regexp_replace(description, 'https?://((([a-z0-9-]+\.)*)(zoom\.us|zoomgov\.com))/s/([0-9]{9,12})[^[:space:]"''<>]*', 'https://\1/j/\5', 'gi'),
  meeting_url = regexp_replace(meeting_url, 'https?://((([a-z0-9-]+\.)*)(zoom\.us|zoomgov\.com))/s/([0-9]{9,12})[^[:space:]"''<>]*', 'https://\1/j/\5', 'gi')
WHERE location    ~* '(zoom\.us|zoomgov\.com)/s/[0-9]'
   OR description ~* '(zoom\.us|zoomgov\.com)/s/[0-9]'
   OR meeting_url ~* '(zoom\.us|zoomgov\.com)/s/[0-9]';
