import { describe, expect, it } from 'vitest'
import { isShareable } from './shareable'

describe('isShareable (2612-DEV-1082)', () => {
  it.each([
    ['guest registration on, not ticketed', true, null, true],
    ['guest registration on, paid', true, 'code', true],
    ['free Zoom meeting, flag off', false, 'free', true],
    ['paid Zoom meeting, flag off', false, 'code', false],
    ['nothing on sale, flag off', false, 'closed', false],
    ['ordinary event, flag off', false, null, false],
    ['flag never set', null, null, false],
  ] as const)('%s', (_label, allow_guest_registration, ticketKind, expected) => {
    expect(isShareable({ allow_guest_registration, ticketKind })).toBe(expected)
  })
})
