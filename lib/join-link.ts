/**
 * The personal join page of one online place: the link the registration and
 * reminder emails carry, and (2612-DEV-1042) the one shown after registering.
 * It opens the portal's Join button, never the raw Zoom URL, so every press is
 * counted. The edge functions keep their own copy: supabase/functions/_shared/app-url.ts.
 */
export function joinPagePath(eventId: string, admissionId: string): string {
  return `/events/${eventId}/join?a=${admissionId}`
}
