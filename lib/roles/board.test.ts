/** [2611-DEV-843] The /roles board's rules. */
import { describe, expect, it } from 'vitest'
import { boardSummary, filterCounts, isoWeek, matchesFilter, rolesChangeable, slotState, splitBoard, splitPast, weekGroups } from './board'
import { toRoleEvents } from './queries'
import type { RoleEvent } from './types'
import { formatDayMonth, formatWeekdayDayMonth, formatWeekdayShort } from '@/lib/format'

const ME = 'me'
const viewer = { profileId: ME, isAdmin: false }

function ev(over: Partial<RoleEvent> = {}): RoleEvent {
  return {
    id: 'e1',
    title: 'Business Preview',
    start_time: '2026-12-01T17:00:00Z',
    end_time: '2026-12-01T18:30:00Z',
    location: null,
    slots: [
      { label: 'HOST', holder: null, requests: [] },
      { label: 'SPEAKER', holder: { profileId: 'p2', name: 'Ana Petrova' }, requests: [] },
    ],
    myRequest: null,
    ...over,
  }
}
const before = new Date('2026-11-30T10:00:00Z').getTime()

describe('slotState', () => {
  const admin = { profileId: ME, isAdmin: true }
  const slot = (label: 'HOST' | 'SPEAKER' | 'PRODUCTS', holder: { profileId: string; name: string } | null = null) => ({ label, holder, requests: [] })

  it('offers an open slot to a member with no request, inside the window', () => {
    expect(slotState(ev(), ev().slots[0], viewer, before)).toEqual({ kind: 'open' })
  })

  it('shows someone else as filled and the viewer as mine, which they can still give up', () => {
    const e = ev({ slots: [slot('HOST', { profileId: ME, name: 'Me' }), ev().slots[1]] })
    expect(slotState(e, e.slots[0], viewer, before)).toEqual({ kind: 'mine', canChange: true })
    expect(slotState(e, e.slots[1], viewer, before)).toEqual({ kind: 'filled', name: 'Ana Petrova' })
  })

  it('marks the slot the viewer asked for and blocks the others, naming the role asked for', () => {
    const e = ev({ myRequest: { label: 'HOST', status: 'pending' }, slots: [slot('HOST'), slot('PRODUCTS')] })
    expect(slotState(e, e.slots[0], viewer, before)).toEqual({ kind: 'requested', canChange: true })
    expect(slotState(e, e.slots[1], viewer, before)).toEqual({ kind: 'blocked', reason: 'asked', myLabel: 'HOST' })
  })

  it('blocks the other slots of an event where the viewer already holds a role', () => {
    const e = ev({ myRequest: { label: 'SPEAKER', status: 'approved' }, slots: [slot('HOST'), slot('SPEAKER', { profileId: ME, name: 'Me' })] })
    expect(slotState(e, e.slots[0], viewer, before)).toEqual({ kind: 'blocked', reason: 'holds', myLabel: 'SPEAKER' })
  })

  it('closes 60 minutes before start for members, at start for admins', () => {
    const fiftyMinutesBefore = new Date('2026-12-01T16:10:00Z').getTime()
    expect(slotState(ev(), ev().slots[0], viewer, fiftyMinutesBefore)).toEqual({ kind: 'blocked', reason: 'closed', myLabel: null })
    expect(slotState(ev(), ev().slots[0], admin, fiftyMinutesBefore)).toEqual({ kind: 'open' })
    const started = new Date('2026-12-01T17:00:00Z').getTime()
    expect(slotState(ev(), ev().slots[0], admin, started)).toEqual({ kind: 'blocked', reason: 'started', myLabel: null })
  })

  it('stops withdrawing and giving up at the cutoff for members, at the start for admins', () => {
    const fiftyMinutesBefore = new Date('2026-12-01T16:10:00Z').getTime()
    const asked = ev({ myRequest: { label: 'HOST', status: 'pending' } })
    expect(slotState(asked, asked.slots[0], viewer, fiftyMinutesBefore)).toEqual({ kind: 'requested', canChange: false })
    expect(slotState(asked, asked.slots[0], admin, fiftyMinutesBefore)).toEqual({ kind: 'requested', canChange: true })
    expect(rolesChangeable(ev(), admin, new Date('2026-12-01T17:00:00Z').getTime())).toBe(false)
  })
})

describe('matchesFilter', () => {
  const full = ev({ slots: [{ label: 'HOST', holder: { profileId: 'p3', name: 'X' }, requests: [] }] })
  it('open: events with at least one empty slot', () => {
    expect(matchesFilter(ev(), 'open', ME)).toBe(true)
    expect(matchesFilter(full, 'open', ME)).toBe(false)
  })
  it('mine: a slot the viewer holds or a request of theirs', () => {
    expect(matchesFilter(ev(), 'mine', ME)).toBe(false)
    expect(matchesFilter(ev({ myRequest: { label: 'HOST', status: 'pending' } }), 'mine', ME)).toBe(true)
    expect(matchesFilter(ev({ slots: [{ label: 'HOST', holder: { profileId: ME, name: 'Me' }, requests: [] }] }), 'mine', ME)).toBe(true)
  })
  it('counts the events each filter keeps', () => {
    expect(filterCounts([ev(), full, ev({ id: 'm', myRequest: { label: 'HOST', status: 'pending' } })], ME)).toEqual({ all: 3, open: 2, mine: 1 })
  })
})

describe('boardSummary', () => {
  it('counts open slots, the events they are in, the viewer\'s roles and pending requests, over events not yet ended', () => {
    const mine = ev({ id: 'm', slots: [{ label: 'HOST', holder: { profileId: ME, name: 'Me' }, requests: [] }, { label: 'PRODUCTS', holder: null, requests: [] }] })
    const asked = ev({ id: 'a', myRequest: { label: 'HOST', status: 'pending' } })
    const ended = ev({ id: 'old', end_time: '2026-11-01T10:00:00Z' })
    expect(boardSummary([mine, asked, ended], ME, before)).toEqual({ gaps: 2, gapEvents: 2, mine: 1, pending: 1 })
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

  it('groups events by week, with each week\'s open slots and the current week marked', () => {
    const groups = weekGroups([
      ev({ id: 'a', start_time: '2026-12-01T17:00:00Z' }),
      ev({ id: 'b', start_time: '2026-12-02T17:00:00Z' }),
      ev({ id: 'c', start_time: '2026-12-08T17:00:00Z', slots: [{ label: 'HOST', holder: { profileId: 'p', name: 'P' }, requests: [] }] }),
    ], before)
    expect(groups.map((g) => [g.week, g.events.map((e) => e.id), g.gaps, g.current])).toEqual([
      [49, ['a', 'b'], 2, true], [50, ['c'], 0, false],
    ])
    expect([formatDayMonth(groups[0].mondayIso), formatDayMonth(groups[0].sundayIso)]).toEqual(['30.11', '06.12'])
  })

  it('keeps the last two ended events above the upcoming ones and folds the rest', () => {
    const at = (id: string, day: number) => ev({ id, start_time: `2026-11-${day}T17:00:00Z`, end_time: `2026-11-${day}T18:00:00Z` })
    const now = new Date('2026-11-20T12:00:00Z').getTime()
    const { shown, earlier } = splitBoard([at('p1', 10), at('p2', 12), at('p3', 14), at('p4', 16), at('u1', 22), at('u2', 24)], now)
    expect(shown.map((e) => e.id)).toEqual(['p3', 'p4', 'u1', 'u2'])
    expect(earlier.map((e) => e.id)).toEqual(['p1', 'p2'])
  })

  it('shows a quarter with nothing left to come in full', () => {
    const now = new Date('2027-02-01T12:00:00Z').getTime()
    const { shown, earlier } = splitBoard([ev({ id: 'x' }), ev({ id: 'y' }), ev({ id: 'z' })], now)
    expect(shown.map((e) => e.id)).toEqual(['x', 'y', 'z'])
    expect(earlier).toEqual([])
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
      { profile_id: 'p2', role_label: 'HOST', status: 'approved', updated_at: '2026-11-20T10:00:00Z', profile: { first_name: 'Ana', last_name: 'Petrova' } },
      { profile_id: ME, role_label: 'PRODUCTS', status: 'pending', updated_at: '2026-11-21T10:00:00Z', profile: { first_name: 'Me', last_name: null } },
      { profile_id: 'p4', role_label: 'PRODUCTS', status: 'pending', updated_at: '2026-11-29T10:00:00Z', profile: { first_name: 'Ivan', last_name: 'Georgiev' } },
      { profile_id: 'p3', role_label: 'PRODUCTS', status: 'pending', updated_at: '2026-11-26T10:00:00Z', profile: { first_name: 'Elena', last_name: null } },
    ],
    location: 'Zoom',
  }
  it('keeps only the event’s slots, in board order, with holders and the viewer’s request', () => {
    const [e] = toRoleEvents([row], ME)
    expect(e.slots).toEqual([
      { label: 'HOST', holder: { profileId: 'p2', name: 'Ana Petrova' }, requests: [] },
      {
        label: 'PRODUCTS', holder: null,
        // Others' pending requests, oldest first; never the viewer's own.
        requests: [
          { profileId: 'p3', name: 'Elena', at: '2026-11-26T10:00:00Z' },
          { profileId: 'p4', name: 'Ivan Georgiev', at: '2026-11-29T10:00:00Z' },
        ],
      },
    ])
    expect(e.myRequest).toEqual({ label: 'PRODUCTS', status: 'pending' })
    expect(e.location).toBe('Zoom')
  })
  it('drops events without any known slot', () => {
    expect(toRoleEvents([{ ...row, event_role_slots: [] }], ME)).toEqual([])
  })
})

describe('formatWeekdayDayMonth', () => {
  it('reads in the UI language, Sofia time', () => {
    expect(formatWeekdayDayMonth('2026-12-01T17:00:00Z', 'en')).toBe('Tue 01.12')
    expect(formatWeekdayDayMonth('2026-12-01T17:00:00Z', 'bg')).toBe('Вт 01.12')
    expect(formatWeekdayShort('2026-12-01T17:00:00Z', 'en')).toBe('Tue')
  })
})
