import { describe, expect, it } from 'vitest'
import { buildPreferencesJson, derivePreferenceState, emailAllowed } from '@/lib/notifications/preferences'

describe('derivePreferenceState (2611-DEV-881)', () => {
  it('is all on for a member with no row', () => {
    const s = derivePreferenceState(null)
    expect(s.inAppEnabled).toBe(true)
    expect(s.emailEnabled).toBe(true)
    expect(s.categories.trips).toEqual({ inApp: true, email: true })
    // Channels a category does not have are null, not on or off.
    expect(s.categories.events.email).toBeNull()
    expect(s.categories.payments.inApp).toBeNull()
  })

  it('reads a category off when any of its keys is false', () => {
    const s = derivePreferenceState({
      in_app_enabled: true,
      email_enabled: false,
      preferences: { in_app: { trip_message: false }, email: {} },
    })
    expect(s.categories.trips.inApp).toBe(false)
    expect(s.categories.events.inApp).toBe(true)
    expect(s.emailEnabled).toBe(false)
  })

  it('fails open on a malformed preferences value', () => {
    const s = derivePreferenceState({ in_app_enabled: true, email_enabled: true, preferences: 'nope' })
    expect(s.categories.trips.inApp).toBe(true)
  })
})

describe('buildPreferencesJson', () => {
  it('writes every type and template of a switched-off category as false', () => {
    const json = buildPreferencesJson({ trips: { inApp: false, email: false }, network: { email: false } })
    expect(json.in_app).toEqual({ trip_request: false, trip_created: false, trip_message: false, trip_attachment: false })
    expect(json.email).toEqual({
      trip_registration_status: false,
      share_guest_registered: false,
      share_guest_attended: false,
      share_guest_cancelled: false,
      share_guest_interested: false,
    })
  })

  it('writes nothing for categories left on', () => {
    expect(buildPreferencesJson({ trips: { inApp: true, email: true } })).toEqual({ in_app: {}, email: {} })
  })

  it('round-trips through derivePreferenceState', () => {
    const json = buildPreferencesJson({ account: { inApp: false } })
    const s = derivePreferenceState({ in_app_enabled: true, email_enabled: true, preferences: json })
    expect(s.categories.account).toEqual({ inApp: false, email: true })
    expect(s.categories.trips).toEqual({ inApp: true, email: true })
  })
})

describe('emailAllowed', () => {
  it('allows when there is no row', () => {
    expect(emailAllowed(null, 'payment_status')).toBe(true)
  })

  it('refuses everything when the global switch is off', () => {
    expect(emailAllowed({ in_app_enabled: true, email_enabled: false, preferences: {} }, 'payment_status')).toBe(false)
  })

  it('refuses a template switched off, allows the rest', () => {
    const row = { in_app_enabled: true, email_enabled: true, preferences: { email: { payment_status: false } } }
    expect(emailAllowed(row, 'payment_status')).toBe(false)
    expect(emailAllowed(row, 'trip_registration_status')).toBe(true)
  })
})
