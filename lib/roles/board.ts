/**
 * [2611-DEV-843] What the /roles board shows, as pure functions: no React, no
 * IO, the clock passed in. The component only renders what these return.
 */
import { TZ } from '@/lib/format'
import { isRoleWindowClosed } from '@/lib/events/role-cutoff'
import type { RoleEvent, RoleSlot } from './types'

/** How one slot reads for the viewer. */
export type SlotState =
  | { kind: 'mine' }                      // the viewer holds it
  | { kind: 'filled'; name: string }      // someone else holds it
  | { kind: 'requested' }                 // the viewer's pending request is for it
  | { kind: 'open'; canRequest: boolean } // nobody holds it

export function slotState(
  event: RoleEvent,
  slot: RoleSlot,
  viewer: { profileId: string; isAdmin: boolean },
  now: number,
): SlotState {
  if (slot.holder) {
    return slot.holder.profileId === viewer.profileId ? { kind: 'mine' } : { kind: 'filled', name: slot.holder.name }
  }
  if (event.myRequest?.status === 'pending' && event.myRequest.label === slot.label) return { kind: 'requested' }
  // One request per member per event, the 60-minute window (admins exempt),
  // and nothing once the event has started: the same gates as the route.
  const windowOpen = viewer.isAdmin
    ? now < new Date(event.start_time).getTime()
    : !isRoleWindowClosed(event.start_time, now)
  return { kind: 'open', canRequest: event.myRequest === null && windowOpen }
}

export type BoardFilter = 'all' | 'open' | 'mine'

export function matchesFilter(event: RoleEvent, filter: BoardFilter, viewerProfileId: string): boolean {
  if (filter === 'open') return event.slots.some((s) => s.holder === null)
  if (filter === 'mine') return event.myRequest !== null || event.slots.some((s) => s.holder?.profileId === viewerProfileId)
  return true
}

const SOFIA_PARTS = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' })

/** The Sofia calendar date of an instant, as a UTC-midnight Date (for day arithmetic only). */
function sofiaDay(iso: string): Date {
  const [y, m, d] = SOFIA_PARTS.format(new Date(iso)).split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d))
}

/** ISO 8601 week number and the Monday that starts it, both in Sofia time. */
export function isoWeek(iso: string): { week: number; monday: Date } {
  const day = sofiaDay(iso)
  const dow = (day.getUTCDay() + 6) % 7 // Monday = 0
  const monday = new Date(day.getTime() - dow * 86_400_000)
  const thursday = new Date(monday.getTime() + 3 * 86_400_000)
  const jan1 = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 1))
  const week = 1 + Math.floor((thursday.getTime() - jan1.getTime()) / (7 * 86_400_000))
  return { week, monday }
}

export type WeekGroup = { key: string; week: number; monday: Date; sunday: Date; events: RoleEvent[] }

/** Consecutive weeks, events in start order. Input must already be sorted by start_time. */
export function groupByWeek(events: readonly RoleEvent[]): WeekGroup[] {
  const groups: WeekGroup[] = []
  for (const event of events) {
    const { week, monday } = isoWeek(event.start_time)
    const key = monday.toISOString().slice(0, 10)
    const last = groups[groups.length - 1]
    if (last && last.key === key) last.events.push(event)
    else groups.push({ key, week, monday, sunday: new Date(monday.getTime() + 6 * 86_400_000), events: [event] })
  }
  return groups
}

/** Past events (already ended) and the rest, order kept. */
export function splitPast(events: readonly RoleEvent[], now: number): { past: RoleEvent[]; upcoming: RoleEvent[] } {
  const past: RoleEvent[] = []
  const upcoming: RoleEvent[] = []
  for (const e of events) (new Date(e.end_time).getTime() <= now ? past : upcoming).push(e)
  return { past, upcoming }
}
