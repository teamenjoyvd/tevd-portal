import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockAuth = vi.fn()
const mockUser = vi.fn()
const mockCreate = vi.fn()
const mockSlot = vi.fn()
let event: Record<string, unknown>
// 2612-DEV-1078: places left per mode, and whether the database refuses the hold.
let left: { online: number | null; in_person: number | null }
let dbFull: boolean
let inserted: Record<string, unknown>[]
// The share link the token resolves to, or null when revoked / unknown.
let shareLink: { id: string } | null
let updates: Record<string, unknown>[]
let productKind: 'single' | 'pack'

const PRODUCT = '11111111-1111-4111-8111-111111111111'
const EVENT = '22222222-2222-4222-8222-222222222222'

vi.mock('@clerk/nextjs/server', () => ({ auth: () => mockAuth(), currentUser: () => mockUser() }))
const remember = vi.fn()
vi.mock('@/lib/server/email-language', () => ({
  siteLanguage: async () => ({ lang: 'en', chosen: true }),
  rememberEmailLanguage: (_db: unknown, ...a: unknown[]) => remember(...a),
}))
vi.mock('@/lib/rate-limit', () => ({ consumeCheckoutSlot: (ip: string) => mockSlot(ip) }))
vi.mock('@/lib/utils/base-url', () => ({ getBaseUrl: async () => 'https://x.test' }))
vi.mock('@/lib/server/stripe/client', () => ({
  isStripeConfigured: () => true,
  getStripe: () => ({ checkout: { sessions: { create: (...a: unknown[]) => mockCreate(...a) } } }),
}))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name === 'event_places_left') return { data: left, error: null }
      if (name !== 'create_ticket_order') throw new Error(name)
      if (dbFull) return { data: null, error: { code: 'TK008' } }
      inserted.push(Object.fromEntries(Object.entries(args).map(([k, v]) => [k.replace(/^p_/, ''), v])))
      return { data: 'order1', error: null }
    },
    from: (table: string) => {
      const q: Record<string, unknown> = {}
      Object.assign(q, {
        select: () => q, eq: () => q, in: () => q, is: () => q,
        order: async () => ({
          data: [{ id: PRODUCT, kind: productKind, series_key: 'tuesday', event_id: null, price_cents: 500, entries: 1, validity_days: 60 }],
          error: null,
        }),
        maybeSingle: async () => ({ data: table === 'calendar_events' ? event : table === 'event_share_links' ? shareLink : { id: 'profile1' }, error: null }),
        update: (r: Record<string, unknown>) => (updates.push(r), q),
        then: (resolve: (v: unknown) => void) => resolve({ error: null }),
      })
      return q
    },
  }),
}))

const { POST } = await import('./route')
const body = { event_id: EVENT, product_id: PRODUCT, name: 'Ann Lee', email: 'ann@example.com', mode: 'online' }
const post = (b: unknown) =>
  POST(new Request('http://x', { method: 'POST', body: JSON.stringify(b), headers: { 'x-forwarded-for': '1.2.3.4, 5.6.7.8' } }))
const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString()

beforeEach(() => {
  event = { id: EVENT, title: 'Tuesday', start_time: minutes(0), end_time: minutes(90), source: 'zoom', series_key: 'tuesday', in_person_capacity: 10, tickets_cancelled_at: null, cancelled_at: null, zoom_event_ref: null, meeting_url: null, location: null }
  left = { online: 100, in_person: 10 }
  dbFull = false
  inserted = []
  shareLink = null
  updates = []
  productKind = 'single'
  mockAuth.mockReset().mockResolvedValue({ userId: null })
  mockUser.mockReset().mockResolvedValue(null)
  mockCreate.mockReset().mockResolvedValue({ id: 'cs_1', client_secret: 'secret' })
  mockSlot.mockReset().mockResolvedValue(true)
})
afterEach(() => vi.restoreAllMocks())

describe('POST /api/tickets/checkout', () => {
  it('lets a guest buy, and stores the session before answering', async () => {
    const res = await post(body)
    expect(await res.json()).toEqual({ client_secret: 'secret' })
    expect(updates).toEqual([{ stripe_checkout_session_id: 'cs_1' }])
    expect(inserted[0]).toMatchObject({ buyer_profile_id: null, door_event_id: null, total_cents: 500 })
    expect(mockSlot).toHaveBeenCalledWith('1.2.3.4')
  })

  it('remembers the language the buyer bought in (2612-DEV-1062)', async () => {
    await post(body)
    expect(remember).toHaveBeenCalledWith('ann@example.com', { lang: 'en', chosen: true })
  })

  it('ignores price and entries in the request', async () => {
    await post({ ...body, price_cents: 1, total_cents: 1, entries: 99 })
    expect(inserted[0]).toMatchObject({ total_cents: 500 })
    expect(inserted[0]).not.toHaveProperty('entries')
    const [params, options] = mockCreate.mock.calls[0]
    expect(params.line_items[0].price_data).toMatchObject({ currency: 'eur', unit_amount: 500 })
    expect(params).toMatchObject({ client_reference_id: 'order1', payment_intent_data: { metadata: { order_id: 'order1' } } })
    expect(options).toEqual({ idempotencyKey: 'order1' })
  })

  it('credits the share link the buyer arrived through (2611-DEV-885)', async () => {
    shareLink = { id: 'link-1' }
    await post({ ...body, share: 'tokTOKtokTOKtok12345_-' })
    expect(inserted[0]).toMatchObject({ share_link_id: 'link-1' })
  })

  it.each([
    ['no token', undefined, { id: 'link-1' }],
    ['a malformed token', 'not a token', { id: 'link-1' }],
    ['a revoked or unknown link', 'tokTOKtokTOKtok12345_-', null],
  ])('credits nobody for %s, and still sells', async (_label, share, link) => {
    shareLink = link
    const res = await post({ ...body, share })
    expect(res.status).toBe(200)
    expect(inserted[0]).toMatchObject({ share_link_id: null })
  })

  it('links a member only for their own verified email', async () => {
    mockAuth.mockResolvedValue({ userId: 'u' })
    mockUser.mockResolvedValue({ emailAddresses: [{ emailAddress: 'Ann@example.com', verification: { status: 'verified' } }] })
    await post(body)
    await post({ ...body, email: 'bob@example.com' })
    expect(inserted.map((r) => r.buyer_profile_id)).toEqual(['profile1', null])
  })

  it.each([
    ['after the 30 minutes', () => { event.end_time = minutes(-31) }, 409],
    ['a cancelled session', () => { event.tickets_cancelled_at = minutes(-1) }, 409],
    ['a cancelled event (2611-DEV-824)', () => { event.cancelled_at = minutes(-1) }, 409],
    ['a Google event', () => { event.source = 'google' }, 404],
    ['an ordinary portal event', () => { event.source = 'portal'; event.series_key = null }, 404],
    ['another series', () => { event.series_key = 'monday' }, 409],
  ])('refuses %s', async (_label, change, status) => {
    change()
    expect((await post(body)).status).toBe(status)
    expect(inserted).toHaveLength(0)
    expect(mockCreate).not.toHaveBeenCalled()
  })

  // 2612-DEV-1078: in the room; online is over at the end.
  it('still sells 29 minutes after the end', async () => {
    event.end_time = minutes(-29)
    expect((await post({ ...body, mode: 'in_person' })).status).toBe(200)
  })

  it('door: refuses a full room and another day, before payment', async () => {
    dbFull = true
    expect(await (await post({ ...body, door: true })).json()).toMatchObject({ code: 'full' })
    dbFull = false
    event.start_time = minutes(3 * 24 * 60)
    event.end_time = minutes(3 * 24 * 60 + 90)
    expect(await (await post({ ...body, door: true })).json()).toMatchObject({ code: 'door_closed' })
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('stores the door event, holding a room place while paying', async () => {
    await post({ ...body, door: true, mode: undefined })
    expect(inserted[0]).toMatchObject({ door_event_id: EVENT, hold_event_id: EVENT, hold_mode: 'in_person' })
  })

  // 2612-DEV-1078: a single is for this evening, and its place is held from the start of payment.
  describe('held places', () => {
    it('holds the place the buyer chose for a single', async () => {
      await post({ ...body, mode: 'in_person' })
      expect(inserted[0]).toMatchObject({ hold_event_id: EVENT, hold_mode: 'in_person' })
    })

    it('holds nothing for a pack', async () => {
      productKind = 'pack'
      expect((await post({ ...body, mode: undefined })).status).toBe(200)
      expect(inserted[0]).toMatchObject({ hold_event_id: null, hold_mode: null })
    })

    it('needs a mode the event offers for a single', async () => {
      expect((await post({ ...body, mode: undefined })).status).toBe(400)
      event.in_person_capacity = null
      expect((await post({ ...body, mode: 'in_person' })).status).toBe(400)
      expect(inserted).toHaveLength(0)
    })

    it('sells no online single once the event has ended, still the room', async () => {
      event.end_time = minutes(-5)
      expect((await post(body)).status).toBe(400)
      expect((await post({ ...body, mode: 'in_person' })).status).toBe(200)
    })

    it('refuses a full mode before making an order', async () => {
      left = { online: 0, in_person: 3 }
      expect(await (await post(body)).json()).toMatchObject({ code: 'full' })
      expect((await post({ ...body, mode: 'in_person' })).status).toBe(200)
      expect(inserted).toHaveLength(1)
    })

    it('says full when the database refuses the hold, and never opens a payment', async () => {
      dbFull = true
      const res = await post(body)
      expect(res.status).toBe(409)
      expect(await res.json()).toMatchObject({ code: 'full' })
      expect(mockCreate).not.toHaveBeenCalled()
    })

    it('gives the place back when the payment cannot start', async () => {
      mockCreate.mockRejectedValue(new Error('stripe down'))
      expect((await post(body)).status).toBe(500)
      expect(updates).toEqual([{ status: 'expired' }])
    })
  })

  it('is rate limited and validates input', async () => {
    expect((await post({ ...body, email: 'x' })).status).toBe(400)
    mockSlot.mockResolvedValue(false)
    expect((await post(body)).status).toBe(429)
    expect(inserted).toHaveLength(0)
  })

  // 2611-DEV-862: several singles in one order, one named person each, no discount.
  describe('bulk', () => {
    const friends = [{ name: 'Bo Ray', email: 'bo@example.com' }, { name: 'Cy Dee', email: 'cy@example.com' }]

    it('charges the price times the quantity and stores who each ticket is for', async () => {
      expect((await post({ ...body, quantity: 3, attendees: friends })).status).toBe(200)
      expect(inserted[0]).toMatchObject({ quantity: 3, attendees: friends, total_cents: 1500 })
      const params = mockCreate.mock.calls[0][0] as { line_items: { quantity: number; price_data: { unit_amount: number } }[] }
      expect(params.line_items).toHaveLength(1)
      expect(params.line_items[0]).toMatchObject({ quantity: 3, price_data: { unit_amount: 500 } })
    })

    it('stores no attendees for a single ticket', async () => {
      await post(body)
      expect(inserted[0]).toMatchObject({ quantity: 1, attendees: null, total_cents: 500 })
      const params = mockCreate.mock.calls[0][0] as { line_items: { quantity: number }[] }
      expect(params.line_items[0].quantity).toBe(1)
    })

    it('needs one person per extra ticket, each with their own email', async () => {
      expect((await post({ ...body, quantity: 3, attendees: friends.slice(0, 1) })).status).toBe(400)
      expect((await post({ ...body, quantity: 2, attendees: [{ name: 'Bo Ray', email: 'ANN@example.com' }] })).status).toBe(400)
      expect((await post({ ...body, quantity: 21, attendees: Array.from({ length: 20 }, (_, i) => ({ name: `P ${i}`, email: `p${i}@example.com` })) })).status).toBe(400)
      expect((await post({ ...body, quantity: 0 })).status).toBe(400)
      expect(inserted).toHaveLength(0)
      expect(mockCreate).not.toHaveBeenCalled()
    })

    // 2611-DEV-871: a ticket without a name goes to the buyer, who forwards it.
    it('takes unnamed tickets and checks only the named emails', async () => {
      const mixed = [null, { name: 'Bo Ray', email: 'bo@example.com' }, null]
      expect((await post({ ...body, quantity: 4, attendees: mixed })).status).toBe(200)
      expect(inserted[0]).toMatchObject({ quantity: 4, attendees: mixed, total_cents: 2000 })
      expect((await post({ ...body, quantity: 3, attendees: [null, { name: 'Bo Ray', email: 'Ann@example.com' }] })).status).toBe(400)
      expect((await post({ ...body, quantity: 3, attendees: [null, { name: 'Bo', email: '' }] })).status).toBe(400)
      expect((await post({ ...body, quantity: 3, attendees: [null] })).status).toBe(400)
      expect(inserted).toHaveLength(1)
    })

    it('sells several only as singles, and not at the door', async () => {
      expect((await post({ ...body, quantity: 2, attendees: friends.slice(0, 1), door: true })).status).toBe(400)
      productKind = 'pack'
      expect((await post({ ...body, quantity: 2, attendees: friends.slice(0, 1) })).status).toBe(400)
      expect(inserted).toHaveLength(0)
      expect(mockCreate).not.toHaveBeenCalled()
    })
  })
})
