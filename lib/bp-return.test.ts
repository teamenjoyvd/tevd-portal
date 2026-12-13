import { describe, expect, it } from 'vitest'
import { ordinalBg, ordinalEn, returnInfo, type MondayPlace } from './bp-return'

const place = (event_id: string, day: number, p: Partial<MondayPlace> = {}): MondayPlace => ({
  event_id, start_time: `2026-11-${String(day).padStart(2, '0')}T18:00:00Z`, status: 'active', attended_online_at: null, ...p,
})

describe('returnInfo (2612-DEV-1029)', () => {
  it('a first Monday is the 1st with nothing attended before', () => {
    expect(returnInfo([place('a', 2)], 'a')).toEqual({ nth: 1, lastAttended: null })
  })

  it('counts earlier Mondays in start order, whatever order they come in', () => {
    const places = [place('c', 16), place('a', 2, { attended_online_at: 'x' }), place('b', 9)]
    expect(returnInfo(places, 'c')).toEqual({ nth: 3, lastAttended: '2026-11-02T18:00:00Z' })
  })

  it('last attended is the latest earlier Monday they were in, never this one or a later one', () => {
    const places = [
      place('a', 2, { attended_online_at: 'x' }), place('b', 9, { attended_online_at: 'y' }),
      place('c', 16, { attended_online_at: 'z' }), place('d', 23, { attended_online_at: 'w' }),
    ]
    expect(returnInfo(places, 'c')).toEqual({ nth: 3, lastAttended: '2026-11-09T18:00:00Z' })
  })

  it('revoked and waitlisted places do not count, and one Monday with two places counts once', () => {
    const places = [place('a', 2, { status: 'revoked' }), place('b', 9), place('b', 9, { attended_online_at: 'x' }), place('c', 16), place('d', 23, { status: 'waitlisted' })]
    expect(returnInfo(places, 'c')).toEqual({ nth: 2, lastAttended: '2026-11-09T18:00:00Z' })
  })

  it('no live place on the Monday asked about is null', () => {
    expect(returnInfo([place('a', 2), place('b', 9, { status: 'revoked' })], 'b')).toBeNull()
  })
})

describe('ordinalEn', () => {
  it.each([[1, '1st'], [2, '2nd'], [3, '3rd'], [4, '4th'], [11, '11th'], [12, '12th'], [13, '13th'], [21, '21st'], [22, '22nd'], [111, '111th']])(
    '%i → %s', (n, s) => expect(ordinalEn(n)).toBe(s),
  )
})

describe('ordinalBg', () => {
  it.each([[1, '1-ви'], [2, '2-ри'], [3, '3-ти'], [4, '4-ти'], [7, '7-ми'], [8, '8-ми'], [11, '11-ти'], [12, '12-ти'], [17, '17-ти'], [21, '21-ви'], [22, '22-ри'], [28, '28-ми']])(
    '%i → %s', (n, s) => expect(ordinalBg(n)).toBe(s),
  )
})
