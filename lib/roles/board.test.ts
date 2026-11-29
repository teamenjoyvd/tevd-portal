/** [2611-DEV-843] The /roles board's rules. */
import { describe, expect, it } from 'vitest'
import { groupByWeek, isoWeek, matchesFilter, slotState, splitPast } from './board'
import { toRoleEvents } from './queries'
import type { RoleEvent } from './types'
import { formatWeekdayDayMonth } from '@/lib/format'

const ME = 'me'
const viewer = { profileId: ME, isAdmin: false }

function ev(over: Partial<RoleEvent> = {}): RoleEvent {
  return {
    id: 'e1',
    title: 'Business Preview',
    start_time: '2026-12-01T17:00:00Z',
    end_time: '2026-12-01T18:30:00Z',
    slots: [
      { label: 'HOST', holder: null },
      { label: 'SPEAKER', holder: { profileId: 'p2', name: 'Ana Petrova' } },
    ],
    myRequest: null,
    ...over,
  }
}
const before = new Date('2026-11-30T10:00:00Z').getTime()

describe('slotState', () => {
  it('offers an open slot to a member with no request, inside the window', () => {
    expect(slotState(ev(), ev().slots[0], viewer, before)).toEqual({ kind: 'open', canRequest: true })
  })

  it('shows someone else as filled and the viewer as mine', () => {
    const e = ev({ slots: [{ label: 'HOST', holder: { profileId: ME, name: 'Me' } }, ev().slots[1]] })
    expect(slotState(e, e.slots[0], viewer, before)).toEqual({ kind: 'mine' })
    expect(slotState(e, e.slots[1], viewer, before)).toEqual({ kind: 'filled', name: 'Ana Petrova' })
  })

  it('marks the slot the viewer asked for and blocks the others: one request per event', () => {
    const e = ev({ myRequest: { label: 'HOST', status: 'pending' }, slots: [{ label: 'HOST', holder: null }, { label: 'PRODUCTS', holder: null }] })
    expect(slotState(e, e.slots[0], viewer, before)).toEqual({ kind: 'requested' })
    expect(slotState(e, e.slots[1], viewer, before)).toEqual({ kind: 'open', canRequest: false })
  })

  it('closes 60 minutes before start for members, at start for admins', () => {
    const fiftyMinutesBefore = new Date('2026-12-01T16:10:00Z').getTime()
    expect(slotState(ev(), ev().slots[0], viewer, fiftyMinutesBefore)).toEqual({ kind: 'open', canRequest: false })
    expect(slotState(ev(), ev().slots[0], { profileId: ME, isAdmin: true }, fiftyMinutesBefore)).toEqual({ kind: 'open', canRequest: true })
    const started = new Date('2026-12-01T17:00:00Z').getTime()
    expect(slotState(ev(), ev().slots[0], { profileId: ME, isAdmin: true }, started)).toEqual({ kind: 'open', canRequest: false })
  })
})

describe('matchesFilter', () => {
  const full = ev({ slots: [{ label: 'HOST', holder: { profileId: 'p3', name: 'X' } }] })
  it('open: events with at least one empty slot', () => {
    expect(matchesFilter(ev(), 'open', ME)).toBe(true)
    expect(matchesFilter(full, 'open', ME)).toBe(false)
  })
  it('mine: a slot the viewer holds or a request of theirs', () => {
    expect(matchesFilter(ev(), 'mine', ME)).toBe(false)
    expect(matchesFilter(ev({ myRequest: { label: 'HOST', status: 'pending' } }), 'mine', ME)).toBe(true)
    expect(matchesFilter(ev({ slots: [{ label: 'HOST', holder: { profileId: ME, name: 'Me' } }] }), 'mine', ME)).toBe(true)
  })
})

describe('weeks', () => {
  it('uses ISO weeks in Sofia time', () => {
    expect(isoWeek('2026-12-01T17:00:00Z').week).toBe(49)
    // Sunday 23:30 UTC is already Monday in Sofia: the next week.
    expect(isoWeek('2026-12-06T23:30:00Z').week).toBe(50)
    // 1 Jan 2027 is a Friday: ISO week 53 of 2026.
    expect(isoWeek('2027-01-01T10:00:00Z').week).toBe(53)
  })

  it('groups consecutive events by week with Monday and Sunday', () => {
    const groups = groupByWeek([
      ev({ id: 'a', start_time: '2026-12-01T17:00:00Z' }),
      ev({ id: 'b', start_time: '2026-12-02T17:00:00Z' }),
      ev({ id: 'c', start_time: '2026-12-08T17:00:00Z' }),
    ])
    expect(groups.map((g) => [g.week, g.events.map((e) => e.id)])).toEqual([[49, ['a', 'b']], [50, ['c']]])
    expect(groups[0].monday.toISOString().slice(0, 10)).toBe('2026-11-30')
    expect(groups[0].sunday.toISOString().slice(0, 10)).toBe('2026-12-06')
  })

  it('splits ended events from the rest', () => {
    const { past, upcoming } = splitPast([ev({ id: 'old', end_time: '2026-11-01T10:00:00Z' }), ev()], before)
    expect(past.map((e) => e.id)).toEqual(['old'])
    expect(upcoming.map((e) => e.id)).toEqual(['e1'])
  })
})

describe('toRoleEvents', () => {
  const row = {
    id: 'e1', title: 'T', start_time: '2026-12-01T17:00:00Z', end_time: '2026-12-01T18:00:00Z',
    event_role_slots: [{ role_label: 'PRODUCTS' }, { role_label: 'HOST' }],
    event_role_requests: [
      { profile_id: 'p2', role_label: 'HOST', status: 'approved', profile: { first_name: 'Ana', last_name: 'Petrova' } },
      { profile_id: ME, role_label: 'PRODUCTS', status: 'pending', profile: { first_name: 'Me', last_name: null } },
    ],
  }
  it('keeps only the event’s slots, in board order, with holders and the viewer’s request', () => {
    const [e] = toRoleEvents([row], ME)
    expect(e.slots).toEqual([
      { label: 'HOST', holder: { profileId: 'p2', name: 'Ana Petrova' } },
      { label: 'PRODUCTS', holder: null },
    ])
    expect(e.myRequest).toEqual({ label: 'PRODUCTS', status: 'pending' })
  })
  it('drops events without any known slot', () => {
    expect(toRoleEvents([{ ...row, event_role_slots: [] }], ME)).toEqual([])
  })
})

describe('formatWeekdayDayMonth', () => {
  it('reads in the UI language, Sofia time', () => {
    expect(formatWeekdayDayMonth('2026-12-01T17:00:00Z', 'en')).toBe('Tue 01.12')
    expect(formatWeekdayDayMonth('2026-12-01T17:00:00Z', 'bg')).toBe('Вт 01.12')
  })
})
