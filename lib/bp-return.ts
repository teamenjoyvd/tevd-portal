/**
 * ADR-024 (2612-DEV-1029): how often a person has come back for the Monday
 * session. Pure, so the counts are tested alone. A "time" is one Monday with a
 * live place; revoked or waitlisted ones don't count.
 */

export type MondayPlace = {
  event_id: string
  start_time: string
  status: string
  attended_online_at: string | null
}

export type ReturnInfo = {
  /** Which Monday this is for the person: 1 is the first. */
  nth: number
  /** The last Monday they were in the meeting, before this one; null when never. */
  lastAttended: string | null
}

const COUNTED = new Set(['pending_zoom', 'active'])

/** This Monday's place in the person's history, or null when they have no place on it. */
export function returnInfo(places: MondayPlace[], eventId: string): ReturnInfo | null {
  const mondays = new Map<string, MondayPlace>()
  for (const p of places) {
    if (!COUNTED.has(p.status)) continue
    const seen = mondays.get(p.event_id)
    if (!seen || (p.attended_online_at && !seen.attended_online_at)) mondays.set(p.event_id, p)
  }
  const ordered = [...mondays.values()].sort((a, b) => a.start_time.localeCompare(b.start_time))
  const index = ordered.findIndex((p) => p.event_id === eventId)
  if (index === -1) return null
  const before = ordered.slice(0, index).filter((p) => p.attended_online_at !== null)
  return { nth: index + 1, lastAttended: before.at(-1)?.start_time ?? null }
}

/** English ordinal for a small count: 1st, 2nd, 3rd, 4th, 11th, 21st. */
export function ordinalEn(n: number): string {
  const mod100 = n % 100
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`
  return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'}`
}

/** Bulgarian ordinal: 1-ви, 2-ри, 3-ти, 7-ми, 8-ми, 11-ти, 21-ви. */
export function ordinalBg(n: number): string {
  const last = n % 10
  const teen = n % 100 >= 11 && n % 100 <= 19
  const suffix = teen ? 'ти' : last === 1 ? 'ви' : last === 2 ? 'ри' : last === 7 || last === 8 ? 'ми' : 'ти'
  return `${n}-${suffix}`
}

/** The ordinal in the reader's language. */
export const ordinal = (n: number, lang: 'en' | 'bg') => (lang === 'bg' ? ordinalBg(n) : ordinalEn(n))
