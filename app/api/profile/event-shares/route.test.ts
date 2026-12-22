/**
 * 2611-DEV-824: a member cannot create a share link for a cancelled event.
 * 2612-DEV-1082: a free Zoom meeting can be shared with guest registration off.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const EVENT_ID = '11111111-1111-4111-8111-111111111111'

let event: Record<string, unknown> | null
let products: Record<string, unknown>[]
let shareWrites: string[]

const supabase = {
  from: (table: string) => {
    // getTicketFlow reads every product with a bare select.
    if (table === 'ticket_products') return { select: async () => ({ data: products, error: null }) }
    let inserted = false
    const chain: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'is', 'order']) chain[m] = () => chain
    chain.single = async () => (table === 'calendar_events' ? { data: event, error: null } : { data: inserted ? { token: 'new-token' } : null, error: null })
    chain.maybeSingle = async () => ({ data: table === 'calendar_events' ? event : null, error: null })
    chain.insert = () => { shareWrites.push(table); inserted = true; return chain }
    chain.update = () => { shareWrites.push(table); return chain }
    return chain
  },
}

vi.mock('@/lib/supabase/with-profile', () => ({
  requireAuth: async () => ({ userId: 'clerk_member' }),
  withProfile: async () => ({ userId: 'clerk_member', supabase, profile: { id: 'p1', role: 'member' }, error: null }),
}))
vi.mock('@/lib/utils/lang-cookie', () => ({ getLangFromCookies: async () => 'en' }))
vi.mock('@/lib/server/event-shares', () => ({ fetchEventShares: vi.fn() }))

const { POST } = await import('./route')
const post = () =>
  POST(new Request('http://x', {
    method: 'POST',
    body: JSON.stringify({ event_id: EVENT_ID, share_method: 'clipboard' }),
  }) as unknown as Parameters<typeof POST>[0])

beforeEach(() => {
  event = { id: EVENT_ID, allow_guest_registration: true, cancelled_at: null }
  products = []
  shareWrites = []
})

/** As the Zoom import writes a session: registrations go through its product. */
const zoomMeeting = () => ({
  id: EVENT_ID, title: 'Meeting', allow_guest_registration: false, cancelled_at: null, tickets_cancelled_at: null,
  source: 'zoom', series_key: 'tuesday', zoom_event_ref: '12345678901', meeting_url: null, location: null, in_person_capacity: null,
  start_time: new Date(Date.now() + 3600_000).toISOString(), end_time: new Date(Date.now() + 7200_000).toISOString(),
})
const seriesProduct = (kind: string, active = true) => ({ kind, active, event_id: null, series_key: 'tuesday' })

describe('POST /api/profile/event-shares', () => {
  it('refuses a cancelled event with event_cancelled and writes no link', async () => {
    event = { ...event, cancelled_at: new Date(Date.now() - 60_000).toISOString() }
    const res = await post()
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('event_cancelled')
    expect(shareWrites).toEqual([])
  })

  it('still refuses an event without guest registration first', async () => {
    event = { ...event, allow_guest_registration: false }
    expect((await post()).status).toBe(400)
  })

  it('makes a link for a free Zoom meeting with guest registration off', async () => {
    event = zoomMeeting()
    products = [seriesProduct('free_registration')]
    const res = await post()
    expect(res.status).toBe(200)
    expect((await res.json()).token).toBe('new-token')
    expect(shareWrites).toEqual(['event_share_links'])
  })

  it.each([
    ['paid', [seriesProduct('single')]],
    ['no longer free', [seriesProduct('free_registration', false)]],
    ['without a product', []],
  ])('refuses a Zoom meeting that is %s', async (_label, rows) => {
    event = zoomMeeting()
    products = rows
    expect((await post()).status).toBe(400)
    expect(shareWrites).toEqual([])
  })

  it('refuses a cancelled free Zoom meeting', async () => {
    event = { ...zoomMeeting(), cancelled_at: new Date().toISOString() }
    products = [seriesProduct('free_registration')]
    expect((await post()).status).toBe(409)
    expect(shareWrites).toEqual([])
  })
})
