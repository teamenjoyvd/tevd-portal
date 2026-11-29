/**
 * 2611-DEV-851 — is this Google Calendar event the same as a linked Zoom
 * session? Zoom's own Google Calendar connection writes every webinar session
 * into Google Calendar, so without this each session would be two events.
 *
 * Import-free: copied for Deno in
 * supabase/functions/_shared/zoom-session-match.ts — change both
 * (lib/server/zoom/session-match.test.ts checks they agree).
 */

export type GoogleSide = {
  title: string
  start_time: string
  meeting_url: string | null
  description: string | null
  location: string | null
}

export type ZoomSide = { title: string; start_time: string; zoom_event_ref: string }

const normTitle = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()

/**
 * Same instant, and either the same title (Zoom names the Google event after
 * the webinar topic) or the webinar id written anywhere in the link,
 * description or location. Zoom prints ids with spaces ("812 3456 7890"), so
 * whitespace is removed before looking for it.
 */
export function sameZoomSession(google: GoogleSide, zoom: ZoomSide): boolean {
  if (Date.parse(google.start_time) !== Date.parse(zoom.start_time)) return false
  if (normTitle(google.title) === normTitle(zoom.title)) return true
  const text = [google.meeting_url, google.description, google.location]
    .filter((v): v is string => v !== null)
    .join(' ')
    .replace(/\s+/g, '')
  return new RegExp(`(^|\\D)${zoom.zoom_event_ref}(\\D|$)`).test(text)
}

/** The one candidate that matches, or null when none or several do: never guess. */
export function uniqueMatch<T>(candidates: readonly T[], isMatch: (c: T) => boolean): T | null {
  const hits = candidates.filter(isMatch)
  return hits.length === 1 ? hits[0] : null
}
