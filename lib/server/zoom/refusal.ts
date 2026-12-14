import type { ZoomWebinar } from './client'

/** A one-off webinar, one session (2611-DEV-859). */
export const ONE_OFF = 5
/** Zoom's approval_type for "registration not required". */
export const NO_REGISTRATION = 2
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

export type SettingsFix = { registration_type?: 2; approval_type?: 1 }

/**
 * 2612-DEV-976: the Zoom settings an admin's import writes so the webinar can
 * be linked: registration with manual approval (approval_type 1 also turns
 * registration on), per session for a recurring one. Null when nothing needs
 * changing, or when only the type is wrong, which no setting fixes.
 */
export function settingsFix(webinar: Pick<ZoomWebinar, 'type' | 'settings'>): SettingsFix | null {
  if (refusalReason(webinar) === 'type') return null
  const fix: SettingsFix = {}
  if (webinar.type === RECURRING_FIXED && webinar.settings.registration_type !== 2) fix.registration_type = 2
  if (webinar.settings.approval_type !== 1) fix.approval_type = 1
  return Object.keys(fix).length === 0 ? null : fix
}

