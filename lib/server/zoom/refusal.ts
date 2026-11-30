import type { ZoomWebinar } from './client'

/** A one-off webinar, one session (2611-DEV-859). */
export const ONE_OFF = 5
/** A recurring webinar with fixed times. Recurring with no fixed time (6) has no sessions to import. */
export const RECURRING_FIXED = 9

/**
 * Why Zoom's settings keep a webinar out of the portal, or null when it can be
 * linked. Registration must be on and approved by us, each session separately
 * for a recurring one. Shared with discovery (2612-DEV-917).
 */
export function refusalReason(webinar: Pick<ZoomWebinar, 'type' | 'settings'>): 'type' | 'registration' | 'approval' | null {
  if (webinar.type !== RECURRING_FIXED && webinar.type !== ONE_OFF) return 'type'
  if (webinar.type === RECURRING_FIXED && webinar.settings.registration_type !== 2) return 'registration'
  if (webinar.settings.approval_type !== 1) return 'approval'
  return null
}

