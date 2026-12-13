/** PROD's Supabase project (scripts/lib/safe-supabase-target.js) and the site it serves. */
const PROD_REF = 'ynykjpnetfwqzdnsgkkg'
const PROD_SITE = 'https://www.teamenjoyvd.com'

/**
 * The portal's address for a link in an email an edge function sends
 * (2612-DEV-1030). APP_BASE_URL wins; PROD's own project falls back to the
 * production site; anywhere else, none, so no link is sent rather than a wrong one.
 */
export function appBaseUrl(configured: string | undefined, supabaseUrl: string | undefined): string | null {
  const own = configured?.trim().replace(/\/+$/, '')
  if (own && /^https?:\/\//.test(own)) return own
  return supabaseUrl?.includes(`//${PROD_REF}.`) ? PROD_SITE : null
}

/** The portal's join page for one online place: never a Zoom link (ADR-017). */
export function joinPageUrl(base: string, eventId: string, admissionId: string): string {
  return `${base}/events/${eventId}/join?a=${admissionId}`
}
