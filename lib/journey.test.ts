import { describe, expect, it } from 'vitest'
import { legacyStatus, type Exit, type Stage } from './journey'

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
