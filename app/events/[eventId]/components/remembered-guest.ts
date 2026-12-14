// 2612-DEV-980: a guest who ticks "Remember me on this device" registers in one
// tap next time. Kept in this browser's local storage only, never sent anywhere.
export const GUEST_KEY = 'tevd-guest'
export const GUEST_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000

export type RememberedGuest = { name: string; email: string }

/** The stored guest, or null when there is none, it is malformed or older than 180 days. */
export function parseGuest(raw: string | null, now: number): RememberedGuest | null {
  if (raw === null) return null
  try {
    const v: unknown = JSON.parse(raw)
    if (typeof v !== 'object' || v === null) return null
    const { name, email, savedAt } = v as Record<string, unknown>
    if (typeof name !== 'string' || typeof email !== 'string' || typeof savedAt !== 'number') return null
    if (name.trim().length < 2 || !email.includes('@') || now - savedAt > GUEST_MAX_AGE_MS) return null
    return { name, email }
  } catch {
    return null
  }
}

export function serializeGuest(guest: RememberedGuest, now: number): string {
  return JSON.stringify({ name: guest.name.trim(), email: guest.email.trim(), savedAt: now })
}
