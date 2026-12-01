// ── lib/stats.ts — /admin/stats grouping (2612-DEV-940) ──────────────────────
// attendance_stats returns one row per event; a series or a week is the sum of
// its events, so the three views can never disagree. Rates are worked out from
// the summed counts, never averaged.

export type EventStat = {
  event_id: string
  title: string
  start_time: string
  series_key: string | null
  /** Monday of the event's week in Europe/Sofia, YYYY-MM-DD. */
  week_start: string
  cancelled: boolean
  registered: number
  online: number
  in_person: number
  in_meeting: number
  participated: number
  /** NULL until the event is over. */
  no_show: number | null
  waitlisted: number
  dropped: number
  revenue_cents: number
  link_visitors: number
}

export type SharerStat = {
  profile_id: string
  name: string | null
  links: number
  visitors: number
  registered: number
  in_meeting: number
  participated: number
}

export const GROUPS = ['event', 'series', 'week'] as const
export type Group = (typeof GROUPS)[number]

export type StatRow = {
  key: string
  /** An event title, a series key (or the first event's title), or the week's Monday. */
  label: string
  start_time: string
  events: number
  registered: number
  online: number
  in_person: number
  in_meeting: number
  participated: number
  /** Over finished events only; NULL when none has finished. */
  no_show: number | null
  /** Registered on finished events: the base of the no-show rate. */
  finished_registered: number
  revenue_cents: number
  link_visitors: number
}

const keyOf = (e: EventStat, g: Group) =>
  g === 'event' ? e.event_id : g === 'week' ? e.week_start : e.series_key ?? `event:${e.event_id}`

/** Sums events into rows per event, series or week, oldest first. */
export function groupStats(events: EventStat[], group: Group): StatRow[] {
  const rows = new Map<string, StatRow>()
  for (const e of [...events].sort((a, b) => a.start_time.localeCompare(b.start_time))) {
    const key = keyOf(e, group)
    const r = rows.get(key) ?? {
      key,
      label: group === 'week' ? e.week_start : group === 'series' && e.series_key ? e.series_key : e.title,
      start_time: e.start_time,
      events: 0, registered: 0, online: 0, in_person: 0, in_meeting: 0, participated: 0,
      no_show: null, finished_registered: 0, revenue_cents: 0, link_visitors: 0,
    }
    r.events++
    r.registered += e.registered
    r.online += e.online
    r.in_person += e.in_person
    r.in_meeting += e.in_meeting
    r.participated += e.participated
    if (e.no_show !== null) {
      r.no_show = (r.no_show ?? 0) + e.no_show
      r.finished_registered += e.registered
    }
    r.revenue_cents += Number(e.revenue_cents)
    r.link_visitors += e.link_visitors
    rows.set(key, r)
  }
  return [...rows.values()]
}

/** a / b, or null when there is nothing to divide by. */
export function rate(a: number | null, b: number): number | null {
  return a === null || b <= 0 ? null : a / b
}

/** Every row summed, for the totals line. */
export function totals(rows: StatRow[]): Omit<StatRow, 'key' | 'label' | 'start_time'> {
  return rows.reduce(
    (t, r) => ({
      events: t.events + r.events,
      registered: t.registered + r.registered,
      online: t.online + r.online,
      in_person: t.in_person + r.in_person,
      in_meeting: t.in_meeting + r.in_meeting,
      participated: t.participated + r.participated,
      no_show: r.no_show === null ? t.no_show : (t.no_show ?? 0) + r.no_show,
      finished_registered: t.finished_registered + r.finished_registered,
      revenue_cents: t.revenue_cents + r.revenue_cents,
      link_visitors: t.link_visitors + r.link_visitors,
    }),
    { events: 0, registered: 0, online: 0, in_person: 0, in_meeting: 0, participated: 0, no_show: null as number | null,
      finished_registered: 0, revenue_cents: 0, link_visitors: 0 },
  )
}
