/**
 * 2612-DEV-1082: the one rule for "can a member invite someone to this event",
 * shared by the calendar popup and POST /api/profile/event-shares. Guest
 * registration is on, or anyone can register for free. Zoom sessions are
 * imported with the flag off and take registrations through their ticket
 * product, so the flag alone hid Share on every free Zoom meeting.
 */
export function isShareable(event: {
  allow_guest_registration: boolean | null
  /** The event's ticket kind; null when it is not ticketed. */
  ticketKind: 'free' | 'code' | 'closed' | null
}): boolean {
  return event.allow_guest_registration === true || event.ticketKind === 'free'
}
