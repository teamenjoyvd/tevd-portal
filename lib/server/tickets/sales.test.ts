import { describe, expect, it } from 'vitest'
import { singleModes, type SaleEvent } from './sales'

// 2612-DEV-1078: what a single ticket can be bought for.
const both = {
  id: 'e1', title: 'Tuesday', start_time: '2026-12-22T17:30:00Z', end_time: '2026-12-22T19:30:00Z', source: 'zoom',
  series_key: 'tuesday', in_person_capacity: 30, tickets_cancelled_at: null, cancelled_at: null,
  zoom_event_ref: 'w', meeting_url: null, location: 'Sofia',
} as SaleEvent
const sale = (over: Partial<SaleEvent> = {}, onlineOver = false) => ({ event: { ...both, ...over }, onlineOver })

describe('singleModes', () => {
  it('offers both while both have places', () => {
    expect(singleModes(sale(), { online: 100, in_person: 30 })).toEqual({ open: ['online', 'in_person'], full: [] })
  })
  it('offers only the other one when one is full', () => {
    expect(singleModes(sale(), { online: 0, in_person: 4 })).toEqual({ open: ['in_person'], full: ['online'] })
    expect(singleModes(sale(), { online: 12, in_person: 0 })).toEqual({ open: ['online'], full: ['in_person'] })
  })
  it('is sold out when both are full', () => {
    expect(singleModes(sale(), { online: 0, in_person: 0 })).toEqual({ open: [], full: ['online', 'in_person'] })
  })
  it('has no limit where there is no capacity', () => {
    expect(singleModes(sale(), { online: null, in_person: null })).toEqual({ open: ['online', 'in_person'], full: [] })
  })
  it('offers only what the event has', () => {
    expect(singleModes(sale({ location: null, in_person_capacity: null }), { online: 5, in_person: null }).open).toEqual(['online'])
  })
  it('stops online once the event has ended, and does not call that full', () => {
    expect(singleModes(sale({}, true), { online: 50, in_person: 3 })).toEqual({ open: ['in_person'], full: [] })
  })
})
