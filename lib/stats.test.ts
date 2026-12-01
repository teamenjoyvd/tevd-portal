import { describe, expect, it } from 'vitest'
import { groupStats, rate, totals, type EventStat } from './stats'

const ev = (over: Partial<EventStat>): EventStat => ({
  event_id: 'e', title: 'Tuesday', start_time: '2026-11-03T17:00:00Z', series_key: 'tuesday', week_start: '2026-11-02',
  cancelled: false, registered: 10, online: 6, in_person: 4, in_meeting: 7, participated: 5, no_show: 3,
  waitlisted: 0, dropped: 1, revenue_cents: 5000, link_visitors: 20, ...over,
})

const events = [
  ev({ event_id: 'e2', start_time: '2026-11-10T17:00:00Z', week_start: '2026-11-09', registered: 4, in_meeting: 1, participated: 1, no_show: 3, revenue_cents: 1000 }),
  ev({ event_id: 'e1' }),
  ev({ event_id: 'e3', title: 'Open day', series_key: null, start_time: '2026-11-12T17:00:00Z', week_start: '2026-11-09', registered: 2, no_show: null, revenue_cents: 0 }),
]

describe('groupStats', () => {
  it('per event, oldest first', () => {
    expect(groupStats(events, 'event').map((r) => r.key)).toEqual(['e1', 'e2', 'e3'])
  })
  it('per series sums its events; an event with no series stands alone', () => {
    const rows = groupStats(events, 'series')
    expect(rows.map((r) => [r.label, r.events, r.registered, r.revenue_cents])).toEqual([
      ['tuesday', 2, 14, 6000],
      ['Open day', 1, 2, 0],
    ])
  })
  it('per Sofia week from Monday', () => {
    expect(groupStats(events, 'week').map((r) => [r.label, r.events, r.registered])).toEqual([
      ['2026-11-02', 1, 10],
      ['2026-11-09', 2, 6],
    ])
  })
  it('the no-show rate counts only finished events', () => {
    const [, week2] = groupStats(events, 'week')
    expect(week2.no_show).toBe(3)
    expect(week2.finished_registered).toBe(4)
    expect(rate(week2.no_show, week2.finished_registered)).toBe(0.75)
  })
  it('the totals are the sum of the rows, whatever the grouping', () => {
    for (const g of ['event', 'series', 'week'] as const) {
      const t = totals(groupStats(events, g))
      expect([t.events, t.registered, t.participated, t.no_show, t.finished_registered, t.revenue_cents]).toEqual([3, 16, 11, 6, 14, 6000])
    }
  })
  it('no rate without a base', () => {
    expect(rate(1, 0)).toBeNull()
    expect(rate(null, 5)).toBeNull()
  })
})
