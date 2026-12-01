import { describe, expect, it } from 'vitest'
import { countVisits, journeyFunnel, maskEmail, reached, legacyStatus, matchesJourneyFilter, needsNudge, type Exit, type Stage } from './journey'

const s = (stage: Stage, exit: Exit | null = null) => legacyStatus({ stage, exit })

describe('legacyStatus', () => {
  it('cancelled and revoked exits are cancelled, whatever the stage', () => {
    expect(s('in_meeting', 'cancelled')).toBe('cancelled')
    expect(s('registered', 'revoked')).toBe('cancelled')
  })
  it('only the meeting itself counts as attended', () => {
    expect(s('in_meeting')).toBe('attended')
    expect(s('participated')).toBe('attended')
    expect(s('clicked')).toBe('confirmed')
  })
  it('a stuck registration is pending', () => {
    expect(s('registered', 'no_email')).toBe('pending')
    expect(s('registered', 'zoom_failed')).toBe('pending')
    expect(s('email_received', 'zoom_pending')).toBe('pending')
  })
  it('a registration on its way is confirmed', () => {
    expect(s('registered')).toBe('confirmed')
    expect(s('email_received')).toBe('confirmed')
  })
})

describe('funnel and needsNudge', () => {
  const rows = [
    { stage: 'registered' as Stage, exit: 'no_email' as Exit },
    { stage: 'email_received' as Stage, exit: null },
    { stage: 'clicked' as Stage, exit: null },
    { stage: 'participated' as Stage, exit: null },
    { stage: 'in_meeting' as Stage, exit: 'cancelled' as Exit },
    { stage: 'registered' as Stage, exit: 'revoked' as Exit },
  ]
  it('counts each stage reached, leaving out the cancelled and revoked', () => {
    expect(journeyFunnel(rows).map((f) => f.n)).toEqual([4, 3, 2, 1, 1])
  })
  it('leaves out a request still waiting for a place', () => {
    expect(journeyFunnel([...rows, { stage: 'registered', exit: 'waitlisted' }])[0].n).toBe(4)
  })
  it('leads with link visitors when given, and rates each step against the one before', () => {
    const bars = journeyFunnel(rows, 8)
    expect(bars.map((b) => b.step)).toEqual(['opened', 'registered', 'email_received', 'clicked', 'in_meeting', 'participated'])
    expect(bars.map((b) => b.n)).toEqual([8, 4, 3, 2, 1, 1])
    expect(bars.map((b) => b.rate)).toEqual([null, 0.5, 0.75, 2 / 3, 0.5, 1])
    expect(reached(bars, 'in_meeting')).toBe(1)
  })
  it('has no rate after a step nobody reached', () => {
    expect(journeyFunnel([], 0).map((b) => b.rate)).toEqual([null, null, null, null, null, null])
    expect(journeyFunnel(rows, null)[0].step).toBe('registered')
  })
  it('nudges only people stuck before the meeting', () => {
    expect(rows.map(needsNudge)).toEqual([true, true, true, false, false, false])
  })
})

describe('countVisits', () => {
  it('counts a guest once a day, a member once across days, and a rolled-up day by what it kept', () => {
    expect(countVisits([
      { visit_day: '2026-12-01', visitor_hash: 'a', profile_id: null, opens: 3 },
      { visit_day: '2026-12-02', visitor_hash: 'a', profile_id: null, opens: 1 },
      { visit_day: '2026-12-01', visitor_hash: 'm1', profile_id: 'p1', opens: 1 },
      { visit_day: '2026-12-02', visitor_hash: 'm2', profile_id: 'p1', opens: 2 },
      { visit_day: '2025-10-01', visitor_hash: 'day', profile_id: null, opens: 9, visitors: 4 },
    ])).toEqual({ opens: 16, visitors: 7 })
    expect(countVisits([])).toEqual({ opens: 0, visitors: 0 })
  })
})

describe('matchesJourneyFilter', () => {
  const r = (stage: Stage, exit: Exit | null = null) => ({ stage, exit })
  it('matches stages, cancelled, nudge and the older statuses', () => {
    expect(matchesJourneyFilter(r('clicked'), 'clicked')).toBe(true)
    expect(matchesJourneyFilter(r('clicked', 'cancelled'), 'clicked')).toBe(false)
    expect(matchesJourneyFilter(r('registered', 'revoked'), 'cancelled')).toBe(true)
    expect(matchesJourneyFilter(r('email_received'), 'nudge')).toBe(true)
    expect(matchesJourneyFilter(r('participated'), 'attended')).toBe(true)
    expect(matchesJourneyFilter(r('participated'), 'all')).toBe(true)
  })
})

describe('maskEmail', () => {
  it.each([
    ['peter@example.com', 'pe***@example.com'],
    ['a@example.com', 'a***@example.com'],
    ['broken', '***'],
  ])('%s → %s', (input, out) => expect(maskEmail(input)).toBe(out))
})
