/**
 * The personal join page of one online place: the link the registration and
 * reminder emails carry, and (2612-DEV-1042) the one shown after registering.
 * It opens the portal's Join button, never the raw Zoom URL, so every press is
 * counted.
 */
export function joinPagePath(eventId: string, admissionId: string): string {
  return `/events/${eventId}/join?a=${admissionId}`
}
