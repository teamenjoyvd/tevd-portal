/**
 * 2611-DEV-829: the admin calendar's Needs attention list, one case per item,
 * through the routes against an in-memory stand-in for the PostgREST calls.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, unknown>
let db: Record<string, Row[]>
let role = 'admin'

function table(name: string) {
  const filters: ((r: Row) => boolean)[] = []
  let patch: Row | null = null
  let single = false
  const rows = () => (db[name] ??= [])
  const q: Record<string, unknown> = {
    select: () => q,
    order: () => q,
    eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), q),
    is: (c: string, v: unknown) => (filters.push((r) => (r[c] ?? null) === v), q),
    not: (c: string, _op: string, v: unknown) => (filters.push((r) => (r[c] ?? null) !== v), q),
    in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), q),
    gt: (c: string, v: number) => (filters.push((r) => Number(r[c]) > v), q),
    // NULL never passes a comparison, as in SQL.
    gte: (c: string, v: string) => (filters.push((r) => r[c] != null && String(r[c]) >= v), q),
    lte: (c: string, v: string) => (filters.push((r) => String(r[c]) <= v), q),
    // Only the Zoom list uses or(): "start_time.is.null,start_time.gte.<iso>".
    or: (expr: string) => {
      const since = expr.split('start_time.gte.')[1]
      filters.push((r) => r.start_time == null || String(r.start_time) >= since)
      return q
    },
    update: (p: Row) => ((patch = p), q),
    maybeSingle: () => ((single = true), q),
    single: () => ((single = true), q),
    then: (resolve: (v: unknown) => void) => {
      const hit = rows().filter((r) => filters.every((f) => f(r)))
      if (patch) hit.forEach((r) => Object.assign(r, patch))
      // The one embed the list reads: a pass's order.
      const out = name === 'ticket_passes'
        ? hit.map((p) => ({ ...p, ticket_orders: db.ticket_orders.find((o) => o.id === p.order_id) ?? null }))
        : hit
      resolve({ data: single ? (out[0] ?? null) : out, error: null })
    },
  }
  return q
}

vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: 'clerk_admin' }) }))
let journey: Record<string, { exit: string | null }[]> = {}
let trackingOk = true
const rpc = vi.fn(async (name: string, args?: { p_event_id: string }) =>
  name === 'email_tracking_ok'
    ? { data: trackingOk, error: null }
    : { data: journey[args!.p_event_id] ?? [], error: null })
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({ from: table, rpc }) }))
vi.mock('@/lib/supabase/guards', () => ({
  getCallerContext: async () =>
    role === 'admin'
      ? { guard: null, profile: { id: 'adm', role: 'admin' } }
      : { guard: Response.json({ error: 'Forbidden' }, { status: 403 }) },
}))

const { GET } = await import('./route')
const { POST } = await import('./[id]/route')

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const E1 = '11111111-1111-4111-8111-111111111111'
const E2 = '22222222-2222-4222-8222-222222222222'
const E3 = '33333333-3333-4333-8333-333333333333'
const list = async () => (await GET()).json()
const post = (id: string, action: string) =>
  POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ action }) }), { params: Promise.resolve({ id }) })

beforeEach(() => {
  role = 'admin'
  db = {
    calendar_events: [],
    event_cancel_notices: [],
    ticket_products: [],
    ticket_passes: [],
    ticket_orders: [],
    event_role_slots: [],
    event_role_requests: [],
    zoom_webinar_discoveries: [],
    ticket_admissions: [],
  }
  journey = {}
  trackingOk = true
})

describe('Needs attention', () => {
  it('is empty when nothing needs a person', async () => {
    db.calendar_events = [
      { id: E1, title: 'Fresh', start_time: ago(-60), cancelled_at: ago(5), cancel_finalised_at: null },
      { id: E2, title: 'Done', start_time: ago(-60), cancelled_at: ago(120), cancel_finalised_at: ago(100) },
    ]
    expect(await list()).toEqual({ failed: [], restored: [], refunds: [], journey: [], zoom: [], estimated: [], email_tracking_ok: true })
  })

  it('lists a finalisation that gave up on an address, with why, and Retry starts it over', async () => {
    db.calendar_events = [{ id: E1, title: 'Monday', start_time: ago(-60), cancelled_at: ago(20), cancel_finalised_at: null, cancel_finalise_at: ago(-5) }]
    db.event_cancel_notices = [
      { event_id: E1, recipient: 'email:bad@example.com', attempts: 3, sent_at: null, last_error: 'email: bounced' },
      { event_id: E1, recipient: 'email:ok@example.com', attempts: 1, sent_at: ago(15), last_error: null },
    ]
    const { failed } = await list()
    expect(failed).toEqual([expect.objectContaining({ id: E1, title: 'Monday', errors: ['bad@example.com: email: bounced'] })])

    expect((await post(E1, 'retry')).status).toBe(200)
    expect(db.event_cancel_notices[0].attempts).toBe(0)
    expect(db.event_cancel_notices[1].attempts).toBe(1)
    expect(Date.parse(db.calendar_events[0].cancel_finalise_at as string)).toBeLessThanOrEqual(Date.now())
  })

  it('lists a cancellation still unfinalised after an hour', async () => {
    db.calendar_events = [{ id: E1, title: 'Stuck', start_time: ago(-60), cancelled_at: ago(90), cancel_finalised_at: null }]
    expect((await list()).failed).toEqual([expect.objectContaining({ id: E1, errors: [] })])
  })

  it('lists an event restored after its notices, until it is marked handled', async () => {
    db.calendar_events = [{ id: E2, title: 'Back', start_time: ago(-60), cancelled_at: null, cancel_finalised_at: ago(30) }]
    expect((await list()).restored).toEqual([expect.objectContaining({ id: E2, title: 'Back' })])

    expect((await post(E2, 'handled')).status).toBe(200)
    expect((await list()).restored).toEqual([])
    expect((await post(E2, 'handled')).status).toBe(409)
  })

  it('lists each active paid ticket for a cancelled one-off event, with a Stripe link', async () => {
    db.calendar_events = [
      { id: E3, title: 'Gala', start_time: ago(-60), cancelled_at: ago(10), cancel_finalised_at: ago(5) },
      { id: E1, title: 'Live', start_time: ago(-60), cancelled_at: null, cancel_finalised_at: null },
    ]
    db.ticket_products = [
      { id: 'gala', event_id: E3, validity_days: null, price_cents: 2500 },
      { id: 'free', event_id: E3, validity_days: null, price_cents: 0 },
      { id: 'live', event_id: E1, validity_days: null, price_cents: 2500 },
    ]
    db.ticket_orders = [
      { id: 'o1', total_cents: 2500, currency: 'eur', stripe_checkout_session_id: 'cs_test_1' },
      { id: 'o2', total_cents: 2500, currency: 'eur', stripe_checkout_session_id: 'cs_test_2' },
    ]
    db.ticket_passes = [
      { id: 'p1', product_id: 'gala', holder_name: 'Ann', holder_email: 'ann@example.com', status: 'active', order_id: 'o1' },
      { id: 'p2', product_id: 'gala', holder_name: 'Ref', holder_email: 'ref@example.com', status: 'void', order_id: 'o2' },
      { id: 'p3', product_id: 'gala', holder_name: 'Comp', holder_email: 'comp@example.com', status: 'active', order_id: null },
      { id: 'p4', product_id: 'free', holder_name: 'Free', holder_email: 'free@example.com', status: 'active', order_id: 'o1' },
      { id: 'p5', product_id: 'live', holder_name: 'Liv', holder_email: 'liv@example.com', status: 'active', order_id: 'o1' },
    ]
    expect((await list()).refunds).toEqual([{
      pass_id: 'p1', event_id: E3, event_title: 'Gala', holder_name: 'Ann', holder_email: 'ann@example.com',
      total_cents: 2500, currency: 'eur', stripe_url: 'https://dashboard.stripe.com/search?query=cs_test_1',
    }])
  })

  it('refuses Retry on an event that is not stuck, and a bad action', async () => {
    db.calendar_events = [{ id: E1, title: 'Live', start_time: ago(-60), cancelled_at: null, cancel_finalised_at: null }]
    expect((await post(E1, 'retry')).status).toBe(409)
    expect((await post(E1, 'delete')).status).toBe(400)
    expect((await post('not-a-uuid', 'retry')).status).toBe(400)
  })

  it('is admin only', async () => {
    role = 'member'
    expect((await GET()).status).toBe(403)
    expect((await post(E1, 'retry')).status).toBe(403)
  })

  it('lists upcoming events with bounced emails, Zoom failures or open roles, and nothing else (2611-DEV-905)', async () => {
    db.calendar_events = [
      { id: E1, title: 'Tuesday', start_time: ago(-120), cancelled_at: null },
      { id: E2, title: 'Fine', start_time: ago(-120), cancelled_at: null },
      { id: E3, title: 'Long gone', start_time: ago(60 * 24), cancelled_at: null },
    ]
    journey = {
      [E1]: [{ exit: 'no_email' }, { exit: 'no_email' }, { exit: 'zoom_failed' }, { exit: null }, { exit: 'cancelled' }],
      [E2]: [{ exit: null }],
      [E3]: [{ exit: 'no_email' }],
    }
    db.event_role_slots = [
      { event_id: E1, role_label: 'Host' }, { event_id: E1, role_label: 'Speaker' },
      { event_id: E2, role_label: 'Host' },
    ]
    db.event_role_requests = [
      { event_id: E1, role_label: 'Host', status: 'approved' },
      { event_id: E1, role_label: 'Speaker', status: 'pending' },
      { event_id: E2, role_label: 'Host', status: 'approved' },
    ]
    expect((await list()).journey).toEqual([
      { id: E1, title: 'Tuesday', start_time: db.calendar_events[0].start_time, no_email: 2, zoom_failed: 1, unfilled_roles: 1 },
    ])
  })

  it('flags an open role only within a day of the start; every event has default roles', async () => {
    db.calendar_events = [
      { id: E1, title: 'Tomorrow', start_time: ago(-60 * 20), cancelled_at: null },
      { id: E2, title: 'Next week', start_time: ago(-60 * 24 * 3), cancelled_at: null },
    ]
    journey = { [E1]: [], [E2]: [] }
    db.event_role_slots = [{ event_id: E1, role_label: 'HOST' }, { event_id: E2, role_label: 'HOST' }]
    db.event_role_requests = []
    expect((await list()).journey).toEqual([
      { id: E1, title: 'Tomorrow', start_time: db.calendar_events[0].start_time, no_email: 0, zoom_failed: 0, unfilled_roles: 1 },
    ])
  })
})

describe('Needs attention: Zoom webinars (2612-DEV-917)', () => {
  it('lists new and refused webinars, not ignored, imported or long past ones', async () => {
    db.zoom_webinar_discoveries = [
      { webinar_id: '111111111', topic: 'New one', start_time: ago(-600), status: 'new', reason: null },
      { webinar_id: '222222222', topic: 'Auto approve', start_time: ago(-600), status: 'refused', reason: 'approval' },
      { webinar_id: '333333333', topic: 'Not for us', start_time: ago(-600), status: 'ignored', reason: null },
      { webinar_id: '444444444', topic: 'Linked', start_time: ago(-600), status: 'imported', reason: null },
      { webinar_id: '555555555', topic: 'Long gone', start_time: ago(3 * 24 * 60), status: 'new', reason: null },
      { webinar_id: '666666666', topic: 'No date', start_time: null, status: 'new', reason: null },
    ]
    const { zoom } = await list()
    expect(zoom.map((z: { webinar_id: string }) => z.webinar_id).sort()).toEqual(['111111111', '222222222', '666666666'])
    expect(zoom.find((z: { webinar_id: string }) => z.webinar_id === '222222222')).toMatchObject({ status: 'refused', reason: 'approval' })
  })

  // 2612-DEV-923
  it('says when email delivery tracking is down', async () => {
    trackingOk = false
    expect((await list()).email_tracking_ok).toBe(false)
  })

  it('lists sessions settled this week whose minutes were estimated, not reported', async () => {
    const start = ago(600)
    db.calendar_events = [
      { id: E1, title: 'Estimated', start_time: start, participation_settled_at: ago(60) },
      { id: E2, title: 'Reported', start_time: ago(600), participation_settled_at: ago(60) },
      { id: E3, title: 'Old', start_time: ago(20_000), participation_settled_at: ago(8 * 24 * 60) },
    ]
    db.ticket_admissions = [
      { event_id: E1, participation_source: 'webhook' },
      { event_id: E1, participation_source: 'report' },
      { event_id: E2, participation_source: 'report' },
      { event_id: E3, participation_source: 'webhook' },
    ]
    expect((await list()).estimated).toEqual([{ id: E1, title: 'Estimated', start_time: start }])
  })
})
