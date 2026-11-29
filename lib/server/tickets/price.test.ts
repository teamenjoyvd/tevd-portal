import { describe, expect, it } from 'vitest'
import { describePrice, planPriceChange } from './price'

/** 2611-DEV-860 — price exceptions on one event (ADR-020). */
const NOW = Date.parse('2026-12-01T10:00:00Z')
const event = { id: 'e1', source: 'zoom', series_key: null, end_time: '2026-12-05T19:00:00Z' }
const product = (id: string, over: object = {}) => ({
  id, kind: 'single', active: true, price_cents: 500, event_id: 'e1', series_key: null, ...over,
})

describe('describePrice', () => {
  it('reads the event’s own single, or free', () => {
    expect(describePrice(event, [product('s')], NOW)).toEqual({
      editable: true, reason: null, state: { kind: 'paid', price_cents: 500 }, series_price_cents: null,
    })
    const free = [product('s', { active: false }), product('f', { kind: 'free_registration', price_cents: 0 })]
    expect(describePrice(event, free, NOW).state).toEqual({ kind: 'free' })
    expect(describePrice(event, [], NOW).state).toEqual({ kind: 'none' })
  })

  it('shows a series price but does not edit it per event', () => {
    const series = { ...event, series_key: 'tuesday' }
    const products = [
      product('pack', { kind: 'pack', price_cents: 2500, event_id: null, series_key: 'tuesday' }),
      product('single', { event_id: null, series_key: 'tuesday' }),
    ]
    expect(describePrice(series, products, NOW)).toMatchObject({ editable: false, reason: 'series', series_price_cents: 500 })
  })

  it('is not editable once sales end, or on an event that is not ticketed', () => {
    expect(describePrice({ ...event, end_time: '2026-12-01T09:00:00Z' }, [product('s')], NOW)).toMatchObject({ editable: false, reason: 'ended' })
    // Sales run 30 minutes past the end.
    expect(describePrice({ ...event, end_time: '2026-12-01T09:45:00Z' }, [product('s')], NOW).editable).toBe(true)
    expect(describePrice({ ...event, source: 'portal' }, [], NOW)).toMatchObject({ editable: false, reason: 'not_ticketed' })
    expect(describePrice({ ...event, source: 'portal' }, [product('s')], NOW).editable).toBe(true)
  })
})

describe('planPriceChange', () => {
  it('changes the price of the single, and adds one when missing', () => {
    expect(planPriceChange('e1', [product('s')], { kind: 'paid', price_cents: 1000 })).toEqual([
      { op: 'update', id: 's', patch: { price_cents: 1000, active: true } },
    ])
    expect(planPriceChange('e1', [], { kind: 'paid', price_cents: 700 })).toEqual([
      { op: 'insert', row: { kind: 'single', event_id: 'e1', price_cents: 700, entries: 1 } },
    ])
    expect(planPriceChange('e1', [product('s')], { kind: 'paid', price_cents: 500 })).toEqual([])
  })

  it('makes it free by switching paid products off, never deleting them', () => {
    const ops = planPriceChange('e1', [product('s'), product('p', { kind: 'pack' })], { kind: 'free' })
    expect(ops).toEqual([
      { op: 'update', id: 's', patch: { active: false } },
      { op: 'update', id: 'p', patch: { active: false } },
      { op: 'insert', row: { kind: 'free_registration', event_id: 'e1', price_cents: 0, entries: 1 } },
    ])
    expect(ops.some((op) => op.op !== 'update' && op.op !== 'insert')).toBe(false)
  })

  it('undoes free by charging again', () => {
    const free = [product('s', { active: false }), product('f', { kind: 'free_registration', price_cents: 0 })]
    expect(planPriceChange('e1', free, { kind: 'paid', price_cents: 500 })).toEqual([
      { op: 'update', id: 's', patch: { price_cents: 500, active: true } },
      { op: 'update', id: 'f', patch: { active: false } },
    ])
    expect(planPriceChange('e1', [product('s', { active: false }), product('f', { kind: 'free_registration', price_cents: 0, active: false })], { kind: 'free' })).toEqual([
      { op: 'update', id: 'f', patch: { active: true } },
    ])
  })

  it('touches only the event’s own products', () => {
    const series = product('series', { event_id: null, series_key: 'tuesday' })
    expect(planPriceChange('e1', [series], { kind: 'free' }).map((op) => (op.op === 'update' ? op.id : op.row.kind))).toEqual([
      'free_registration',
    ])
  })
})
