import { describe, expect, it } from 'vitest'
import { hidesCancelled, showCancelledEvents } from './site-settings'

function client(value: unknown) {
  const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: value === undefined ? null : { value }, error: null }) }
  return { from: () => chain } as unknown as Parameters<typeof showCancelledEvents>[0]
}

describe('showCancelledEvents (2612-DEV-968)', () => {
  it('is on when no row exists', async () => expect(await showCancelledEvents(client(undefined))).toBe(true))
  it("is off only when the row says 'false'", async () => {
    expect(await showCancelledEvents(client('false'))).toBe(false)
    expect(await showCancelledEvents(client('true'))).toBe(true)
  })
})

describe('hidesCancelled', () => {
  const at = '2026-12-01T10:00:00Z'
  it('hides a cancelled event from non-admins when the setting is off', () => {
    expect(hidesCancelled(at, 'member', false)).toBe(true)
    expect(hidesCancelled(at, 'guest', false)).toBe(true)
  })
  it('never hides from admins, an event not cancelled, or when the setting is on', () => {
    expect(hidesCancelled(at, 'admin', false)).toBe(false)
    expect(hidesCancelled(null, 'member', false)).toBe(false)
    expect(hidesCancelled(at, 'member', true)).toBe(false)
  })
})
