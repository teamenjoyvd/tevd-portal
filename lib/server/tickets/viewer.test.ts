import { describe, expect, it } from 'vitest'
import { describeViewerTicket } from './viewer'

/** 2611-DEV-855 — the popup's ticket state for one viewer. */
const NOW = Date.parse('2026-12-01T10:00:00Z')
const event = { id: 'e1', series_key: 'tuesday', ended: false, cancelled: false }
const product = (id: string, over: object = {}) => ({ id, kind: 'single', active: true, price_cents: 500, event_id: null, series_key: 'tuesday', ...over })
const pass = (over: object = {}) => ({
  id: 'p1', product_id: 'pack', status: 'active', expires_at: '2027-01-01T00:00:00Z', entries_total: 5, admissions: [], ...over,
})

describe('describeViewerTicket', () => {
  it('sells at the single price, cheapest first', () => {
    const t = describeViewerTicket(event, [product('pack', { kind: 'pack', price_cents: 2000 }), product('single')], [], NOW)
    expect(t).toEqual({
      kind: 'code', selling: true, price_cents: 500, admitted: false, admitted_mode: null, requested: false, pass_entries_left: 0,
    })
  })

  it('counts entries left on a valid pass, and sees an admission for this event', () => {
    const products = [product('pack', { kind: 'pack' })]
    const used = pass({ admissions: [{ event_id: 'e1', status: 'active' }, { event_id: 'e0', status: 'revoked' }] })
    expect(describeViewerTicket(event, products, [used], NOW)).toMatchObject({ admitted: true, pass_entries_left: 4 })
  })

  it('ignores void, expired and other events’ passes', () => {
    const products = [product('pack', { kind: 'pack' }), product('other', { series_key: 'monday' })]
    const passes = [pass({ status: 'void' }), pass({ expires_at: '2026-11-01T00:00:00Z' }), pass({ product_id: 'other' })]
    expect(describeViewerTicket(event, products, passes, NOW)).toMatchObject({ admitted: false, pass_entries_left: 0 })
  })

  it.each([
    ['free registration', [product('f', { kind: 'free_registration', price_cents: 0 })], { kind: 'free', selling: false }],
    ['no product yet', [], { kind: 'closed', selling: false, price_cents: null }],
    ['sales stopped, passes still valid', [product('s', { active: false })], { kind: 'code', selling: false, price_cents: null }],
  ])('%s', (_label, products, expected) => {
    expect(describeViewerTicket(event, products, [], NOW)).toMatchObject(expected)
  })

  it('opens a free registration on an event with no product yet when registration is on (2612-DEV-926)', () => {
    expect(describeViewerTicket({ ...event, open: true }, [], [], NOW)).toMatchObject({ kind: 'free' })
    // A product of any kind means someone set the event up: it decides.
    expect(describeViewerTicket({ ...event, open: true }, [product('s')], [], NOW)).toMatchObject({ kind: 'code' })
  })

  it('tells an in-person place from an online one, and a request from a place', () => {
    const products = [product('f', { kind: 'free_registration', price_cents: 0 })]
    const place = (status: string, mode: string) => pass({ product_id: 'f', entries_total: 1, admissions: [{ event_id: 'e1', status, mode }] })
    expect(describeViewerTicket(event, products, [place('active', 'in_person')], NOW))
      .toMatchObject({ admitted: true, admitted_mode: 'in_person', requested: false })
    expect(describeViewerTicket(event, products, [place('pending_zoom', 'online')], NOW))
      .toMatchObject({ admitted: true, admitted_mode: 'online' })
    expect(describeViewerTicket(event, products, [place('waitlisted', 'online')], NOW))
      .toMatchObject({ admitted: false, admitted_mode: null, requested: true })
  })

  it('never offers a free pass as entries to spend, even after a cancel or while waiting', () => {
    const products = [product('f', { kind: 'free_registration', price_cents: 0 })]
    const passes = [
      pass({ product_id: 'f', entries_total: 1, admissions: [{ event_id: 'e1', status: 'revoked', mode: 'online' }] }),
      pass({ product_id: 'f', entries_total: 1, admissions: [{ event_id: 'e1', status: 'waitlisted', mode: 'online' }] }),
    ]
    expect(describeViewerTicket(event, products, passes, NOW).pass_entries_left).toBe(0)
  })

  it('stops selling once the event is over or cancelled', () => {
    expect(describeViewerTicket({ ...event, ended: true }, [product('s')], [], NOW).selling).toBe(false)
    expect(describeViewerTicket({ ...event, cancelled: true }, [product('s')], [], NOW).selling).toBe(false)
  })
})
