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
    expect(t).toEqual({ kind: 'code', selling: true, price_cents: 500, admitted: false, pass_entries_left: 0 })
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

  it('stops selling once the event is over or cancelled', () => {
    expect(describeViewerTicket({ ...event, ended: true }, [product('s')], [], NOW).selling).toBe(false)
    expect(describeViewerTicket({ ...event, cancelled: true }, [product('s')], [], NOW).selling).toBe(false)
  })
})
