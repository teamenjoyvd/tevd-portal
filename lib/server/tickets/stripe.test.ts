import type Stripe from 'stripe'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockSend = vi.fn()
vi.mock('@/lib/email/send', () => ({ sendTransactionalEmail: (p: unknown) => mockSend(p) }))
const mockCredit = vi.fn()
const mockArrived = vi.fn()
vi.mock('@/lib/server/tickets/sharer', () => ({
  creditOrderShare: (_db: unknown, orderId: string) => mockCredit(orderId),
  notifyArrived: (_db: unknown, rows: unknown) => mockArrived(rows),
}))

const { fulfillOrder } = await import('./fulfill')
const { handleStripeEvent } = await import('./stripe-events')
const { sendPassEmail } = await import('./pass-email')
const { assertKeyMatchesEnvironment, getPublishableKey, isStripeConfigured } = await import('@/lib/server/stripe/client')

type Client = Parameters<typeof sendPassEmail>[0]
type Row = Record<string, unknown>

const at = (r: Row, path: string) => path.split('.').reduce<unknown>((v, k) => (v as Row | undefined)?.[k], r)

/** In-memory tables; `fulfill_ticket_order_v2` behaves like the SQL function (tested in supabase/tests). */
function fakeDb(tables: Record<string, Row[]>, fail: { upsert?: boolean } = {}) {
  const from = (name: string) => {
    const rows = (tables[name] ??= [])
    const filters: ((r: Row) => boolean)[] = []
    let patch: Row | null = null
    let by: string | null = null
    const run = () => {
      const hit = rows.filter((r) => filters.every((f) => f(r)))
      if (patch !== null) for (const r of hit) Object.assign(r, patch)
      if (by !== null) hit.sort((a, b) => String(a[by!]).localeCompare(String(b[by!])))
      return hit.map((r) => ({ ...r }))
    }
    const query = {
      select: () => query,
      eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), query),
      is: (c: string, v: unknown) => (filters.push((r) => (r[c] ?? null) === v), query),
      in: (c: string, list: unknown[]) => (filters.push((r) => list.includes(r[c])), query),
      gt: (c: string, v: string) => (filters.push((r) => String(at(r, c)) > v), query),
      lt: (c: string, v: number) => (filters.push((r) => Number(r[c] ?? 0) < v), query),
      order: (c: string) => ((by = c), query),
      limit: () => query,
      update: (p: Row) => ((patch = p), query),
      insert: async (r: Row | Row[]) => (rows.push(...[r].flat()), { error: null }),
      upsert: async (r: Row) => {
        if (fail.upsert) return { error: { message: 'down' } }
        rows.push(r)
        return { error: null }
      },
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      then: (resolve: (v: unknown) => void) => resolve({ data: run(), error: null }),
    }
    return query
  }
  const rpc = async (_name: string, args: Row) => {
    const order = tables.ticket_orders.find((o) => o.id === args.p_order_id)
    const just = order !== undefined && ['pending', 'expired'].includes(String(order.status))
    if (just && order) {
      order.status = 'paid'
      const buyer = { name: 'Ann', email: 'ann@example.com' }
      // A null attendee is an unnamed ticket, held by the buyer (2611-DEV-871).
      const people = [buyer, ...((order.attendees as ({ name: string; email: string } | null)[] | undefined) ?? []).map((a) => a ?? buyer)]
      people.forEach((person, i) =>
        tables.ticket_passes.push({
          id: `pass${i + 1}`, order_id: order.id, order_seq: i + 1, status: 'active', holder_name: person.name, holder_email: person.email,
          unlock_code: i === 0 ? 'ABCD2345' : `WXYZ234${i}`, qr_token: i === 0 ? 'tok' : `tok${i}`, entries_total: 1, expires_at: '2027-01-01T00:00:00Z',
          email_sent_at: null, email_claimed_at: null, email_attempts: 0, product_id: 'p1',
        }),
      )
    }
    const passes = tables.ticket_passes.filter((p) => p.order_id === args.p_order_id).map((p) => ({ ...p }))
    return { data: { just_fulfilled: just, pass: passes[0], passes, door_admission_id: null, door_error: null }, error: null }
  }
  return { from, rpc } as unknown as Client
}

vi.mock('@/lib/utils/base-url', () => ({ getBaseUrl: async () => 'https://portal.example' }))

let tables: Record<string, Row[]>
let session: Row
let supabase: Client
const stripe = {
  checkout: { sessions: { retrieve: async () => session } },
  charges: { retrieve: async () => ({ metadata: { order_id: 'o1' } }) },
} as unknown as Stripe
const zoomCancel = vi.fn()
const zoom = { register: vi.fn(), cancel: zoomCancel }
const deps = () => ({ supabase, stripe, zoom, sendEmail: (id: string, eventId: string | null) => sendPassEmail(supabase, id, eventId) })
const event = (type: string, object: Row, id = 'evt1') => ({ id, type, data: { object } }) as unknown as Stripe.Event

beforeEach(() => {
  tables = {
    ticket_orders: [{ id: 'o1', status: 'pending', quantity: 1, total_cents: 500, currency: 'eur', stripe_checkout_session_id: 'cs_1', buyer_email: 'Ann@example.com' }],
    ticket_passes: [],
    stripe_events: [],
    profiles: [{ id: 'admin1', role: 'admin' }],
    member_notifications: [],
    ticket_audit: [],
    ticket_admissions: [],
  }
  zoomCancel.mockReset().mockResolvedValue(undefined)
  session = { id: 'cs_1', client_reference_id: 'o1', payment_status: 'paid', amount_total: 500, currency: 'eur', metadata: { event_id: 'e1' } }
  supabase = fakeDb(tables)
  mockSend.mockReset().mockResolvedValue({ sent: true })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('fulfillOrder', () => {
  it('two callers at once produce one pass and one email', async () => {
    const results = await Promise.all([fulfillOrder(deps(), 'cs_1'), fulfillOrder(deps(), 'cs_1')])
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled'])
    expect(tables.ticket_passes).toHaveLength(1)
    expect(mockSend).toHaveBeenCalledTimes(1)
  })

  it('credits the share link once, on the first fulfilment (2611-DEV-893)', async () => {
    mockCredit.mockReset()
    await Promise.all([fulfillOrder(deps(), 'cs_1'), fulfillOrder(deps(), 'cs_1')])
    await fulfillOrder(deps(), 'cs_1')
    expect(mockCredit).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['amount', { amount_total: 1 }, 'mismatch'],
    ['currency', { currency: 'bgn' }, 'mismatch'],
    ['unpaid', { payment_status: 'unpaid' }, 'unpaid'],
    ['another session', { id: 'cs_2' }, 'not_found'],
    ['no reference', { client_reference_id: null }, 'not_found'],
  ])('does not fulfil: %s', async (_label, patch, status) => {
    Object.assign(session, patch)
    expect(await fulfillOrder(deps(), 'cs_1')).toEqual({ status })
    expect(tables.ticket_passes).toHaveLength(0)
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('fulfils an expired order when its payment arrives', async () => {
    tables.ticket_orders[0].status = 'expired'
    expect(await fulfillOrder(deps(), 'cs_1')).toMatchObject({ status: 'fulfilled', justFulfilled: true })
  })

  it('still shows the pass when the email throws', async () => {
    mockSend.mockRejectedValue(new Error('down'))
    expect(await fulfillOrder(deps(), 'cs_1')).toMatchObject({ status: 'fulfilled' })
  })
})

describe('sendPassEmail', () => {
  it('stops after three failed attempts and never holds the code in the log meta', async () => {
    mockSend.mockResolvedValue({ sent: false, error: 'x' })
    await fulfillOrder(deps(), 'cs_1')
    for (let i = 0; i < 4; i++) {
      tables.ticket_passes[0].email_claimed_at = null
      await sendPassEmail(supabase, 'pass1')
    }
    expect(mockSend).toHaveBeenCalledTimes(3)
    expect(JSON.stringify(mockSend.mock.calls[0][0].meta)).not.toContain('ABCD2345')
  })

  it('carries the code, the QR code and non-refundable, in the one language the holder reads (2612-DEV-1063)', async () => {
    await fulfillOrder(deps(), 'cs_1')
    const { html, attachments } = mockSend.mock.calls[0][0]
    for (const text of ['ABCD2345', 'не подлежи на възстановяване', 'cid:ticket-qr']) expect(html).toContain(text)
    expect(html).not.toContain('non-refundable')
    expect(attachments).toHaveLength(1)
  })

  it.each([
    ['the holder', [{ email: 'ann@example.com', lang: 'en' }], 'ann@example.com'],
    ['the buyer, for a friend who has used no language here', [{ email: 'ann@example.com', lang: 'en' }], 'bob@example.com'],
  ])('writes in the language of %s', async (_label, rows, holder) => {
    tables.email_languages = rows
    await fulfillOrder({ ...deps(), sendEmail: async () => undefined }, 'cs_1')
    tables.ticket_passes[0].holder_email = holder
    await sendPassEmail(supabase, 'pass1')
    expect(mockSend.mock.calls[0][0].html).toContain('This ticket is non-refundable.')
  })

  it('never calls a ticket nobody bought non-refundable (2612-DEV-1058)', async () => {
    await fulfillOrder({ ...deps(), sendEmail: async () => undefined }, 'cs_1')
    tables.ticket_passes[0].order_id = null
    await sendPassEmail(supabase, 'pass1')
    const { html } = mockSend.mock.calls[0][0]
    expect(html).toContain('ABCD2345')
    expect(html).not.toMatch(/non-refundable|не подлежи на възстановяване/)
  })
})

// 2612-DEV-1055
describe('the join page a ticket email links to', () => {
  const days = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString()
  const evening = (id: string, start: number, over: Row = {}): Row => ({
    id, series_key: 'tuesday', start_time: days(start), end_time: days(start + 0.1), cancelled_at: null, tickets_cancelled_at: null, ...over,
  })
  const product = (over: Row = {}): Row => ({ id: 'p1', kind: 'single', event_id: null, series_key: 'tuesday', ...over })
  const links = () => [...new Set([...String(mockSend.mock.calls.at(-1)![0].html).matchAll(/\/events\/([^/"]+)\/join([^"]*)"/g)].map((m) => `${m[1]}${m[2]}`))]
  beforeEach(() => {
    tables.ticket_products = [product()]
    tables.calendar_events = [evening('e2', 8), evening('e1', 1), evening('e0', -6)]
  })

  it('the evening it was bought for, not merely the next one', async () => {
    session.metadata = { event_id: 'e2' }
    await fulfillOrder(deps(), 'cs_1')
    expect(links()).toEqual(['e2'])
    const { html } = mockSend.mock.calls[0][0]
    for (const text of ['https://portal.example/events/e2/join', 'Включете се онлайн']) expect(html).toContain(text)
    expect(html).not.toMatch(/(href|src)="[^"]*(zoom|ABCD2345)/i)
  })

  it.each([
    ['is over', 'e0', {}],
    ['is cancelled', 'e2', { cancelled_at: '2026-12-01T00:00:00Z' }],
    ['has its tickets cancelled', 'e2', { tickets_cancelled_at: '2026-12-01T00:00:00Z' }],
    ['is gone', 'nope', {}],
  ])('the next session when that evening %s', async (_label, id, over) => {
    Object.assign(tables.calendar_events.find((e) => e.id === id) ?? {}, over)
    session.metadata = { event_id: id }
    await fulfillOrder(deps(), 'cs_1')
    expect(links()).toEqual(['e1'])
  })

  it('the next session for a pass with no known evening: a retry, a resend, an admin pass', async () => {
    await fulfillOrder({ ...deps(), sendEmail: async () => undefined }, 'cs_1')
    await sendPassEmail(supabase, 'pass1')
    expect(links()).toEqual(['e1'])
  })

  it("a one-off event's own page", async () => {
    tables.ticket_products = [product({ event_id: 'e2', series_key: null })]
    await fulfillOrder({ ...deps(), sendEmail: async () => undefined }, 'cs_1')
    await sendPassEmail(supabase, 'pass1')
    expect(links()).toEqual(['e2'])
  })

  it.each([
    ['nothing is ahead', () => { tables.calendar_events = [evening('e0', -6)] }],
    ['the next session is after the ticket expires', () => { tables.calendar_events = [evening('e9', 900)] }],
    ['it is a free place', () => { tables.ticket_products = [product({ kind: 'free_registration' })] }],
    ['the lookup fails', () => { Object.defineProperty(tables, 'ticket_products', { get: () => { throw new Error('down') } }) }],
  ])('no link, but still an email, when %s', async (_label, arrange) => {
    arrange()
    session.metadata = {}
    await fulfillOrder(deps(), 'cs_1')
    expect(mockSend).toHaveBeenCalledTimes(1)
    expect(links()).toEqual([])
    expect(mockSend.mock.calls[0][0].html).toContain('ABCD2345')
  })
})

describe('handleStripeEvent', () => {
  const completed = () => event('checkout.session.completed', { id: 'cs_1' })

  it('a replay creates nothing', async () => {
    await handleStripeEvent(deps(), completed())
    await handleStripeEvent(deps(), completed())
    expect(tables.ticket_passes).toHaveLength(1)
    expect(tables.stripe_events).toHaveLength(1)
    expect(mockSend).toHaveBeenCalledTimes(1)
  })

  it('an event whose handling failed is processed on redelivery', async () => {
    const broken = { ...deps(), stripe: { checkout: { sessions: { retrieve: async () => { throw new Error('down') } } } } as unknown as Stripe }
    await expect(handleStripeEvent(broken, completed())).rejects.toThrow()
    expect(tables.stripe_events).toHaveLength(0)
    await handleStripeEvent(deps(), completed())
    expect(tables.ticket_passes).toHaveLength(1)
  })

  it('alerts admins about a wrong amount', async () => {
    session.amount_total = 1
    await handleStripeEvent(deps(), completed())
    expect(tables.ticket_passes).toHaveLength(0)
    expect(tables.member_notifications).toHaveLength(1)
  })

  it('expires only a pending order', async () => {
    await handleStripeEvent(deps(), event('checkout.session.expired', { id: 'cs_1' }))
    expect(tables.ticket_orders[0].status).toBe('expired')
    tables.ticket_orders[0].status = 'paid'
    await handleStripeEvent(deps(), event('checkout.session.expired', { id: 'cs_1' }, 'evt2'))
    expect(tables.ticket_orders[0].status).toBe('paid')
  })

  it.each([
    ['charge.dispute.created', { charge: 'ch_1' }, 'disputed'],
    ['charge.refunded', { refunded: true, metadata: { order_id: 'o1' } }, 'refunded'],
  ])('%s voids the pass and alerts', async (type, object, reason) => {
    await fulfillOrder(deps(), 'cs_1')
    await handleStripeEvent(deps(), event(type, object))
    expect(tables.ticket_passes[0]).toMatchObject({ status: 'void', void_reason: reason })
    expect(tables.member_notifications).toHaveLength(1)
    expect(tables.ticket_audit).toHaveLength(1)
  })

  // 2611-DEV-862
  it('a bulk order emails each person their own pass, and a refund voids them all', async () => {
    Object.assign(tables.ticket_orders[0], {
      quantity: 3, total_cents: 1500, attendees: [{ name: 'Bob', email: 'bob@example.com' }, { name: 'Cy', email: 'cy@example.com' }],
    })
    session.amount_total = 1500
    const result = await fulfillOrder(deps(), 'cs_1')
    expect(result.status === 'fulfilled' && result.passes.map((p) => p.holder_email)).toEqual(['ann@example.com', 'bob@example.com', 'cy@example.com'])
    expect(mockSend.mock.calls.map(([arg]) => (arg as { to: string }).to)).toEqual(['ann@example.com', 'bob@example.com', 'cy@example.com'])

    await handleStripeEvent(deps(), event('charge.refunded', { refunded: true, metadata: { order_id: 'o1' } }))
    expect(tables.ticket_passes.every((p) => p.status === 'void' && p.void_reason === 'refunded')).toBe(true)
    expect(tables.ticket_audit).toHaveLength(3)
    expect(tables.member_notifications).toHaveLength(1)
  })

  // 2611-DEV-871
  it('sends an unnamed ticket to the buyer, numbered and with forward wording', async () => {
    Object.assign(tables.ticket_orders[0], { quantity: 3, total_cents: 1500, attendees: [null, { name: 'Cy', email: 'cy@example.com' }] })
    session.amount_total = 1500
    await fulfillOrder(deps(), 'cs_1')
    const sent = mockSend.mock.calls.map(([arg]) => arg as { to: string; subject: string; html: string })
    expect(sent.map((m) => m.to)).toEqual(['ann@example.com', 'ann@example.com', 'cy@example.com'])
    // Its own subject, so a mail client does not fold the two into one thread.
    expect(sent.map((m) => m.subject)).toEqual(['Вашият билет', 'Билет 2 от 3', 'Вашият билет'])
    expect(sent.map((m) => m.html.includes('Препратете този имейл'))).toEqual([false, true, false])
  })

  // 2612-DEV-1053
  describe('a refund ends the places', () => {
    const hour = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString()
    const place = (id: string, over: Row = {}): Row => ({
      id, pass_id: 'pass1', event_id: 'e1', mode: 'online', status: 'active', zoom_ref: `z-${id}`, zoom_join_link: 'https://zoom.example/j',
      device_token_hash: 'hash', attended_online_at: null, checked_in_at: null, calendar_events: { end_time: hour(2) }, ...over,
    })
    const refund = (id = 'evt-r', refunded = true) =>
      event('charge.refunded', { refunded, amount_refunded: 500, metadata: { order_id: 'o1' } }, id)
    const status = () => Object.fromEntries(tables.ticket_admissions.map((r) => [r.id, r.status]))
    const alerts = () => tables.member_notifications.map((n) => n.message)
    beforeEach(async () => fulfillOrder(deps(), 'cs_1'))

    it('revokes what is ahead, cancels it in Zoom, and leaves attended and past places alone', async () => {
      tables.ticket_admissions = [
        place('online'),
        place('room', { mode: 'in_person', zoom_ref: null }),
        place('met', { attended_online_at: hour(-1) }),
        place('over', { calendar_events: { end_time: hour(-1) } }),
        place('other', { pass_id: 'someone-else' }),
      ]
      await handleStripeEvent(deps(), refund())
      expect(status()).toEqual({ online: 'revoked', room: 'revoked', met: 'active', over: 'active', other: 'active' })
      expect(tables.ticket_admissions[0]).toMatchObject({ zoom_ref: null, zoom_join_link: null, device_token_hash: null, cancelled_by: null })
      expect(zoomCancel).toHaveBeenCalledExactlyOnceWith({ eventId: 'e1', ref: 'z-online' })
      expect(tables.ticket_audit.filter((a) => a.action === 'revoke_admission')).toHaveLength(2)
      expect(alerts()).toEqual([
        'A ticket payment was refunded. Its pass is void. Places ended: 2. Already in the meeting or the room: 1. Remove them by hand.',
      ])
    })

    it('a dispute does the same', async () => {
      tables.ticket_admissions = [place('online')]
      await handleStripeEvent(deps(), event('charge.dispute.created', { charge: 'ch_1' }))
      expect(status()).toEqual({ online: 'revoked' })
    })

    it('when Zoom refuses, the place is ended, stays listed as in Zoom, and the event is done', async () => {
      tables.ticket_admissions = [place('online')]
      zoomCancel.mockRejectedValue(new Error('down'))
      await handleStripeEvent(deps(), refund())
      expect(tables.ticket_admissions[0]).toMatchObject({ status: 'revoked', zoom_ref: 'z-online', zoom_join_link: null })
      expect(alerts()[0]).toContain('Still registered in Zoom: 1.')
      expect(tables.stripe_events).toHaveLength(1)
    })

    it('a redelivery finishes what an interrupted one left, and a second event repeats nothing', async () => {
      tables.ticket_passes[0].status = 'void'
      tables.ticket_admissions = [place('online')]
      await handleStripeEvent(deps(), refund())
      expect(status()).toEqual({ online: 'revoked' })
      await handleStripeEvent(deps(), refund('evt-again'))
      expect(zoomCancel).toHaveBeenCalledTimes(1)
      expect(alerts()).toHaveLength(1)
    })

    it('a partial refund ends nothing', async () => {
      tables.ticket_admissions = [place('online')]
      await handleStripeEvent(deps(), refund('evt-p', false))
      expect(status()).toEqual({ online: 'active' })
      expect(zoomCancel).not.toHaveBeenCalled()
    })
  })

  it('keeps the pass on a partial refund', async () => {
    await fulfillOrder(deps(), 'cs_1')
    await handleStripeEvent(deps(), event('charge.refunded', { refunded: false, metadata: { order_id: 'o1' } }))
    expect(tables.ticket_passes[0].status).toBe('active')
  })

  // 2612-DEV-930
  describe('records how much went back', () => {
    const refunded = (amount: number, full: boolean, id: string) =>
      event('charge.refunded', { refunded: full, amount_refunded: amount, currency: 'eur', metadata: { order_id: 'o1' } }, id)

    it('a partial refund, then the rest: the amount grows and the passes go void at the end', async () => {
      await fulfillOrder(deps(), 'cs_1')
      await handleStripeEvent(deps(), refunded(200, false, 'evt-r1'))
      expect(tables.ticket_orders[0]).toMatchObject({ refunded_cents: 200 })
      expect(tables.ticket_orders[0].refunded_at).toEqual(expect.any(String))
      expect(tables.ticket_passes[0].status).toBe('active')
      expect(tables.member_notifications).toHaveLength(1)
      expect(JSON.stringify(tables.member_notifications[0])).toContain('2,00')

      await handleStripeEvent(deps(), refunded(500, true, 'evt-r2'))
      expect(tables.ticket_orders[0]).toMatchObject({ refunded_cents: 500 })
      expect(tables.ticket_passes[0]).toMatchObject({ status: 'void', void_reason: 'refunded' })
    })

    it('a late event with a smaller cumulative amount never lowers it', async () => {
      await fulfillOrder(deps(), 'cs_1')
      await handleStripeEvent(deps(), refunded(300, false, 'evt-r2'))
      await handleStripeEvent(deps(), refunded(100, false, 'evt-r1'))
      expect(tables.ticket_orders[0]).toMatchObject({ refunded_cents: 300 })
    })

    it('a charge for an order that is not ours changes no order', async () => {
      await handleStripeEvent(deps(), event('charge.refunded', { refunded: false, amount_refunded: 100, metadata: { order_id: 'other' } }, 'evt-r3'))
      expect(tables.ticket_orders[0].refunded_cents).toBeUndefined()
    })
  })

  it('retries a refund that arrives before its pass, and ignores foreign charges', async () => {
    const refund = event('charge.refunded', { refunded: true, metadata: { order_id: 'o1' } })
    await expect(handleStripeEvent(deps(), refund)).rejects.toThrow()
    await fulfillOrder(deps(), 'cs_1')
    await handleStripeEvent(deps(), refund)
    expect(tables.ticket_passes[0].status).toBe('void')
    await handleStripeEvent(deps(), event('charge.refunded', { refunded: true, metadata: {} }, 'evt3'))
    await handleStripeEvent(deps(), event('charge.refunded', { refunded: true, metadata: { order_id: 'other' } }, 'evt4'))
  })
})

describe('key guard', () => {
  it('never hands a swapped secret key to a page', () => {
    const [secret, publishable] = ['sk', 'pk'].map((k) => [k, 'test', 'x'].join('_'))
    vi.stubEnv('STRIPE_SECRET_KEY', publishable)
    vi.stubEnv('NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY', secret)
    expect(getPublishableKey()).toBeNull()
    expect(isStripeConfigured()).toBe(false)
    vi.stubEnv('STRIPE_SECRET_KEY', secret)
    vi.stubEnv('NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY', publishable)
    expect(isStripeConfigured()).toBe(true)
    vi.unstubAllEnvs()
  })

  it('refuses a live key outside production', () => {
    vi.stubEnv('VERCEL_ENV', 'preview')
    const live = ['sk', 'live', 'x'].join('_')
    expect(() => assertKeyMatchesEnvironment(live)).toThrow()
    expect(() => assertKeyMatchesEnvironment(['sk', 'test', 'x'].join('_'))).not.toThrow()
    vi.stubEnv('VERCEL_ENV', 'production')
    expect(() => assertKeyMatchesEnvironment(live)).not.toThrow()
    vi.unstubAllEnvs()
  })
})
