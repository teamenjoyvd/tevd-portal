import { describe, expect, it } from 'vitest'
import { funnel, maskEmail, legacyStatus, matchesJourneyFilter, needsNudge, type Exit, type Stage } from './journey'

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
    expect(funnel(rows).map((f) => f.n)).toEqual([4, 3, 2, 1, 1])
  })
  it('nudges only people stuck before the meeting', () => {
    expect(rows.map(needsNudge)).toEqual([true, true, true, false, false, false])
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
