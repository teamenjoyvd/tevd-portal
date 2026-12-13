import { afterEach, describe, expect, it, vi } from 'vitest'
import { BP_SERIES, bpFill, bpSeriesKey, pickBpSession } from './session'

const H = 3_600_000
const now = Date.parse('2026-12-14T17:00:00Z')
const row = (id: string, startH: number, over: object = {}) => ({
  id, title: 'Business Preview', online_capacity: 100, cancelled_at: null, tickets_cancelled_at: null,
  start_time: new Date(now + startH * H).toISOString(), end_time: new Date(now + (startH + 1.5) * H).toISOString(), ...over,
})

describe('pickBpSession (2612-DEV-1026)', () => {
  it('opens the current session until it ends', () => {
    expect(pickBpSession([row('next', 168), row('now', -1)], now)?.id).toBe('now')
  })
  it('then the next one', () => {
    expect(pickBpSession([row('next', 168), row('over', -2)], now)?.id).toBe('next')
  })
  it('skips a cancelled Monday', () => {
    expect(pickBpSession([row('cancelled', 2, { cancelled_at: 'x' }), row('tickets', 9, { tickets_cancelled_at: 'x' }), row('next', 168)], now)?.id).toBe('next')
  })
  it('finds nothing between series', () => {
    expect(pickBpSession([row('over', -3)], now)).toBeNull()
    expect(pickBpSession([], now)).toBeNull()
  })
})

describe('bpFill', () => {
  it.each([[0, 'open'], [29, 'open'], [30, 'filling'], [99, 'filling'], [100, 'full'], [120, 'full']] as const)('%i places: %s', (n, fill) => {
    expect(bpFill(n, 100)).toBe(fill)
  })
  it('uses the linked capacity, else 100', () => {
    expect(bpFill(10, 10)).toBe('full')
    expect(bpFill(99, null)).toBe('filling')
    expect(bpFill(100, null)).toBe('full')
  })
})

describe('bpSeriesKey', () => {
  afterEach(() => vi.unstubAllEnvs())
  it('is the Monday series, whatever the query says', () => {
    expect(bpSeriesKey('e2e-abc')).toBe(BP_SERIES)
  })
  it('takes an e2e series only on the E2E server', () => {
    vi.stubEnv('BP_SERIES_PARAM', '1')
    expect(bpSeriesKey('e2e-abc-1')).toBe('e2e-abc-1')
    expect(bpSeriesKey('tuesday')).toBe(BP_SERIES)
    expect(bpSeriesKey(undefined)).toBe(BP_SERIES)
  })
})
