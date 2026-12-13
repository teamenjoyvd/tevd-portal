import { describe, expect, it } from 'vitest'
import { getTicketFlow } from './flow'

type Row = Record<string, unknown>

/** Only what getTicketFlow reads: one event by id, then every product. */
function fakeDb(events: Row[], products: Row[]) {
  return {
    from: (table: string) => {
      if (table === 'ticket_products') return { select: async () => ({ data: products, error: null }) }
      let id: unknown
      const q = {
        select: () => q,
        eq: (_c: string, v: unknown) => ((id = v), q),
        maybeSingle: async () => ({ data: events.find((e) => e.id === id) ?? null, error: null }),
      }
      return q
    },
  } as unknown as Parameters<typeof getTicketFlow>[0]
}

const DAY = 86_400_000
const monday = (i: number): Row => ({
  id: `00000000-0000-4000-8000-00000000000${i}`,
  title: 'Business Preview',
  start_time: new Date(Date.now() + (1 + 7 * i) * DAY).toISOString(),
  end_time: new Date(Date.now() + (1 + 7 * i) * DAY + 90 * 60_000).toISOString(),
  source: 'zoom', series_key: 'monday', allow_guest_registration: false,
  tickets_cancelled_at: null, cancelled_at: null, zoom_event_ref: '12345678901',
  meeting_url: null, location: null, in_person_capacity: null,
})
const seriesFree = { kind: 'free_registration', active: true, event_id: null, series_key: 'monday' }

describe('getTicketFlow for the Monday series (2612-DEV-1025)', () => {
  it('resolves the next four Mondays to free, not selling', async () => {
    const events = [0, 1, 2, 3].map(monday)
    const db = fakeDb(events, [seriesFree, { kind: 'single', active: true, event_id: null, series_key: 'tuesday' }])
    for (const e of events) {
      expect(await getTicketFlow(db, e.id as string)).toMatchObject({ kind: 'free', selling: false, event: { modes: ['online'] } })
    }
  })

  it('reports selling while a paid product is left on one session', async () => {
    const e = monday(0)
    const stray = { kind: 'single', active: true, event_id: e.id, series_key: null }
    expect(await getTicketFlow(fakeDb([e], [seriesFree, stray]), e.id as string)).toMatchObject({ kind: 'free', selling: true })
    expect(await getTicketFlow(fakeDb([e], [seriesFree, { ...stray, active: false }]), e.id as string)).toMatchObject({ kind: 'free', selling: false })
  })
})
