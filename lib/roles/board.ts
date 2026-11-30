/**
 * [2611-DEV-843] What the /roles board shows, as pure functions: no React, no
 * IO, the clock passed in. The component only renders what these return.
 */
import { TZ } from '@/lib/format'
import { isRoleWindowClosed } from '@/lib/events/role-cutoff'
import { SLOT_LABELS, type RoleEvent, type RoleSlot, type SlotLabel } from './types'

/** Why an empty slot can't be requested by the viewer (2611-DEV-875). */
export type BlockReason =
  | 'started' // the event has started: nobody changes roles from the board
  | 'closed'  // inside the 60-minute cutoff (members only)
  | 'holds'   // the viewer already holds another role here
  | 'asked'   // the viewer already asked for another role here

/** How one slot reads for the viewer. */
export type SlotState =
  | { kind: 'mine'; canChange: boolean }                       // the viewer holds it
  | { kind: 'filled'; name: string }                           // someone else holds it
  | { kind: 'requested'; canChange: boolean }                  // the viewer's pending request is for it
  | { kind: 'open' }                                           // nobody holds it, and the viewer may ask
  | { kind: 'blocked'; reason: BlockReason; myLabel: SlotLabel | null } // nobody holds it, but the viewer may not ask

type Viewer = { profileId: string; isAdmin: boolean }

/**
 * Whether the viewer may still request, withdraw or give up a role here: the
 * 60-minute window (admins exempt), and never once the event has started. The
 * route lets an admin withdraw at any time; the board stops at the start so it
 * never rewrites who did a past event.
 */
export function rolesChangeable(event: RoleEvent, viewer: Viewer, now: number): boolean {
  const start = new Date(event.start_time).getTime()
  if (now >= start) return false
  return viewer.isAdmin || !isRoleWindowClosed(event.start_time, now)
}

export function slotState(event: RoleEvent, slot: RoleSlot, viewer: Viewer, now: number): SlotState {
  const changeable = rolesChangeable(event, viewer, now)
  if (slot.holder) {
    return slot.holder.profileId === viewer.profileId
      ? { kind: 'mine', canChange: changeable }
      : { kind: 'filled', name: slot.holder.name }
  }
  const mine = event.myRequest
  if (mine?.status === 'pending' && mine.label === slot.label) return { kind: 'requested', canChange: changeable }
  // One active request per member per event, then the window: the same gates as the route.
  const myLabel = mine && (SLOT_LABELS as readonly string[]).includes(mine.label) ? (mine.label as SlotLabel) : null
  if (!changeable) {
    return { kind: 'blocked', reason: now >= new Date(event.start_time).getTime() ? 'started' : 'closed', myLabel }
  }
  if (mine) return { kind: 'blocked', reason: mine.status === 'approved' ? 'holds' : 'asked', myLabel }
  return { kind: 'open' }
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

/** One week of the table: its band and its events (2611-DEV-875). */
export type WeekGroup = {
  /** The Monday, YYYY-MM-DD: a stable key. */
  key: string
  week: number
  /** Monday and Sunday as instants inside that Sofia day, for formatDayMonth. */
  mondayIso: string
  sundayIso: string
  current: boolean
  /** Slots nobody holds, over this week's events. */
  gaps: number
  events: RoleEvent[]
}

const DAY = 86_400_000
// Noon UTC is the same calendar day in Sofia (UTC+2/+3), so formatting it in
// Sofia time can't slip a day.
const NOON = 12 * 3_600_000

/** Events grouped by ISO week (Sofia time). Input must already be sorted by start_time. */
export function weekGroups(events: readonly RoleEvent[], now: number): WeekGroup[] {
  const thisWeek = isoWeek(new Date(now).toISOString()).monday.getTime()
  const groups: WeekGroup[] = []
  for (const event of events) {
    const { week, monday } = isoWeek(event.start_time)
    const key = monday.toISOString().slice(0, 10)
    let g = groups[groups.length - 1]
    if (!g || g.key !== key) {
      g = {
        key, week,
        mondayIso: new Date(monday.getTime() + NOON).toISOString(),
        sundayIso: new Date(monday.getTime() + 6 * DAY + NOON).toISOString(),
        current: monday.getTime() === thisWeek,
        gaps: 0,
        events: [],
      }
      groups.push(g)
    }
    g.events.push(event)
    g.gaps += event.slots.filter((s) => s.holder === null).length
  }
  return groups
}

/** The heading's counts, over events that haven't ended (2611-DEV-875). */
export type BoardSummary = { gaps: number; gapEvents: number; mine: number; pending: number }

export function boardSummary(events: readonly RoleEvent[], viewerProfileId: string, now: number): BoardSummary {
  const sum: BoardSummary = { gaps: 0, gapEvents: 0, mine: 0, pending: 0 }
  for (const e of splitPast(events, now).upcoming) {
    const gaps = e.slots.filter((s) => s.holder === null).length
    sum.gaps += gaps
    if (gaps > 0) sum.gapEvents++
    sum.mine += e.slots.filter((s) => s.holder?.profileId === viewerProfileId).length
    if (e.myRequest?.status === 'pending') sum.pending++
  }
  return sum
}

/** How many events each filter keeps. */
export function filterCounts(events: readonly RoleEvent[], viewerProfileId: string): Record<BoardFilter, number> {
  return {
    all: events.length,
    open: events.filter((e) => matchesFilter(e, 'open', viewerProfileId)).length,
    mine: events.filter((e) => matchesFilter(e, 'mine', viewerProfileId)).length,
  }
}

/** How many ended events stay in the table above the upcoming ones. */
export const RECENT_PAST = 2

/**
 * What the table shows and what folds under "Earlier this quarter"
 * (2611-DEV-845): the last RECENT_PAST ended events, then everything still to
 * come. A quarter with nothing left to come shows all of it, nothing folded.
 */
export function splitBoard(events: readonly RoleEvent[], now: number): { shown: RoleEvent[]; earlier: RoleEvent[] } {
  const { past, upcoming } = splitPast(events, now)
  if (upcoming.length === 0) return { shown: past, earlier: [] }
  const cut = Math.max(0, past.length - RECENT_PAST)
  return { shown: [...past.slice(cut), ...upcoming], earlier: past.slice(0, cut) }
}

/** Past events (already ended) and the rest, order kept. */
export function splitPast(events: readonly RoleEvent[], now: number): { past: RoleEvent[]; upcoming: RoleEvent[] } {
  const past: RoleEvent[] = []
  const upcoming: RoleEvent[] = []
  for (const e of events) (new Date(e.end_time).getTime() <= now ? past : upcoming).push(e)
  return { past, upcoming }
}
