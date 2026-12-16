import { createHash } from 'crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The real action, device, flow, redeem and release code over an in-memory
// PostgREST subset. Faked: the database, Zoom, email sending, Clerk, cookies.

type Row = Record<string, unknown>
const h = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>,
  rpc: vi.fn(),
  jar: new Map<string, string>(),
  after: [] as (() => unknown)[],
  rateLimit: vi.fn(),
  zoom: { register: vi.fn(), cancel: vi.fn() },
  send: vi.fn(),
  userId: null as string | null,
  notify: vi.fn(),
  interest: vi.fn(),
}))

function fakeDb() {
  const from = (table: string) => {
    let rows = h.tables[table] ?? (h.tables[table] = [])
    let mode: 'select' | 'update' | 'delete' = 'select'
    let patch: Row = {}
    const run = () => {
      const out = rows.map((r) => ({ ...r, ...(mode === 'update' ? patch : {}) }))
      if (mode === 'update') for (const r of rows) Object.assign(r, patch)
      if (mode === 'delete') h.tables[table] = h.tables[table].filter((r) => !rows.includes(r))
      return out
    }
    const keep = (f: (r: Row) => boolean) => {
      rows = rows.filter(f)
      return q
    }
    const get = (r: Row, path: string) => path.split('.').reduce<unknown>((v, k) => (v as Row | undefined)?.[k], r)
    const q = {
      select: () => q,
      update: (p: Row) => { mode = 'update'; patch = p; return q },
      delete: () => { mode = 'delete'; return q },
      insert: async (row: Row) => { h.tables[table].push(row); return { error: null } },
      upsert: async (row: Row) => {
        const key = table === 'email_languages' ? 'email' : 'admission_id'
        h.tables[table] = [...h.tables[table].filter((r) => r[key] !== row[key]), row]
        return { error: null }
      },
      eq: (k: string, v: unknown) => keep((r) => get(r, k) === v),
      neq: (k: string, v: unknown) => keep((r) => get(r, k) !== v),
      is: (k: string, v: unknown) => keep((r) => (get(r, k) ?? null) === v),
      not: (k: string) => keep((r) => (get(r, k) ?? null) !== null),
      in: (k: string, v: unknown[]) => keep((r) => v.includes(get(r, k))),
      ilike: (k: string, v: string) => keep((r) => String(get(r, k)).toLowerCase() === v.replace(/\\(.)/g, '$1').toLowerCase()),
      // As in SQL, NULL is never less than anything.
      lt: (k: string, v: string | number) => keep((r) => (get(r, k) ?? null) !== null && (get(r, k) as string) < (v as string)),
      gt: (k: string, v: string | number) => keep((r) => (get(r, k) as string) > (v as string)),
      order: () => q,
      limit: () => q,
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      then: (ok: (v: unknown) => void) => ok({ data: run(), error: null }),
    }
    return q
  }
  return { from, rpc: h.rpc }
}

vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => fakeDb() }))
vi.mock('@/lib/server/zoom/port', () => ({ createZoomPort: () => h.zoom }))
vi.mock('@/lib/email/send', () => ({ sendTransactionalEmail: h.send }))
vi.mock('@/lib/notifications/share-events', () => ({ notifySharerOfRegistration: h.notify, notifySharerOfInterest: h.interest }))
vi.mock('@/lib/utils/base-url', () => ({ getBaseUrl: async () => 'https://portal.example' }))
vi.mock('next/server', () => ({ after: (f: () => unknown) => h.after.push(f) }))
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-for': '203.0.113.5, 10.0.0.1' }),
  cookies: async () => ({
    get: (name: string) => (h.jar.has(name) ? { value: h.jar.get(name) } : undefined),
    getAll: () => [...h.jar].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string) => h.jar.set(name, value),
  }),
}))
vi.mock('@clerk/nextjs/server', () => ({
  auth: async () => ({ userId: h.userId }),
  currentUser: async () => ({
    emailAddresses: [{ id: 'm1', emailAddress: 'Member@example.com', verification: { status: 'verified' } }],
    primaryEmailAddressId: 'm1',
  }),
}))

import * as actions from './tickets'
import { heldAdmissions } from '@/lib/server/tickets/held'
import { releaseLeft } from '@/lib/server/tickets/release'
import { getTicketFlow } from '@/lib/server/tickets/flow'
import { createServiceClient } from '@/lib/supabase/service'

const EV = '11111111-1111-4111-8111-111111111111'
const A1 = '22222222-2222-4222-8222-222222222222'
const A2 = '33333333-3333-4333-8333-333333333333'
const PASS = '44444444-4444-4444-8444-444444444444'
const CODE = 'ABCD2345'
const LINK = 'https://zoom.example/j/secret'
const iso = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString()
const sha = (text: string) => createHash('sha256').update(text).digest('hex')

function admission(over: Row = {}): Row {
  return {
    id: A1, pass_id: PASS, event_id: EV, attendee_name: 'Ann', attendee_email: 'ann@example.com', mode: 'online',
    status: 'active', device_token_hash: null, zoom_ref: 'r1', zoom_join_link: LINK, zoom_attempts: 1,
    zoom_attempted_at: null, zoom_left_at: null, attended_online_at: null,
    calendar_events: h.tables.calendar_events[0], ticket_passes: { status: 'active' }, ...over,
  }
}
async function runAfter() {
  for (const f of h.after.splice(0)) await f()
}
const sentText = () => JSON.stringify(h.send.mock.calls)
const oneTimeCode = () => /letter-spacing:5px[^>]*>(\d{6})</.exec(h.send.mock.calls.at(-1)![0].html as string)![1]

beforeEach(() => {
  h.jar.clear()
  h.after.length = 0
  h.userId = null
  h.tables = {
    calendar_events: [{
      id: EV, title: 'Tuesday', start_time: iso(-5), end_time: iso(60), source: 'zoom', series_key: 'tuesday', tickets_cancelled_at: null, cancelled_at: null,
    }],
    ticket_products: [{ kind: 'single', active: true, event_id: null, series_key: 'tuesday' }],
    ticket_passes: [{
      id: PASS, unlock_code: CODE, holder_name: 'Ann', holder_email: 'ann@example.com', entries_total: 3, status: 'active',
      expires_at: iso(9999), qr_token: 'qr', email_sent_at: null, email_attempts: 0, ticket_products: { kind: 'single' },
    }],
    ticket_admissions: [],
    ticket_device_codes: [],
    profiles: [],
  }
  h.rateLimit.mockReset().mockReturnValue({ data: true, error: null })
  h.rpc.mockReset().mockImplementation(async (name: string, args: unknown) => h.rateLimit(name, args))
  h.zoom.register.mockReset().mockResolvedValue({ ref: 'r2', joinLink: LINK })
  h.zoom.cancel.mockReset().mockResolvedValue(undefined)
  h.send.mockReset().mockResolvedValue({ sent: true })
  h.notify.mockReset()
  h.interest.mockReset()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('flow', () => {
  const kind = async () => (await getTicketFlow(createServiceClient(), EV))?.kind
  it('is decided by the product', async () => {
    expect(await kind()).toBe('code')
    h.tables.ticket_products[0].active = false
    expect(await kind()).toBe('code')
    h.tables.ticket_products.push({ kind: 'free_registration', active: true, event_id: null, series_key: 'tuesday' })
    expect(await kind()).toBe('free')
    h.tables.ticket_products = []
    expect(await kind()).toBe('closed')
  })
  it('counts a cancelled event as cancelled, like a cancelled session (2611-DEV-824)', async () => {
    const flow = () => getTicketFlow(createServiceClient(), EV)
    expect((await flow())?.event.cancelled).toBe(false)
    h.tables.calendar_events[0].cancelled_at = iso(-1)
    expect((await flow())?.event.cancelled).toBe(true)
  })
  it('leaves Google events and portal events without a product to the guest flow', async () => {
    h.tables.ticket_products = []
    for (const source of ['google', 'portal']) {
      h.tables.calendar_events[0].source = source
      expect(await kind()).toBeUndefined()
    }
  })
})

describe('free registration', () => {
  const input = { eventId: EV, name: 'Ann Lee', email: 'ann@example.com' }
  const answer = (created: boolean, row: Row) =>
    h.rpc.mockImplementation(async (name: string, args: unknown) => {
      if (name !== 'register_free_admission') return h.rateLimit(name, args)
      return { data: { created, admission: row }, error: null }
    })
  beforeEach(() => {
    h.tables.ticket_products = [{ kind: 'free_registration', active: true, event_id: null, series_key: 'tuesday' }]
    h.tables.ticket_admissions = [admission({ status: 'pending_zoom', zoom_ref: null, zoom_join_link: null, zoom_attempts: 0 })]
  })

  it('claims this device and emails a portal link, never a Zoom link', async () => {
    answer(true, h.tables.ticket_admissions[0])
    expect(await actions.registerFree(input)).toEqual({ ok: true, admissionId: A1, ready: true, mode: 'online' })
    await runAfter()
    expect(sentText()).toContain(`https://portal.example/events/${EV}/join?a=${A1}`)
    expect(sentText()).not.toContain('zoom.example')
    // Delivery events reach this person through the log row (2611-DEV-887).
    expect(h.send.mock.calls[0][0]).toMatchObject({ template: 'ticket_link', admissionId: A1 })
    expect(await actions.joinAdmission({ admissionId: A1 })).toEqual({ ok: true, url: LINK })
  })

  it('remembers the language the person registered in (2612-DEV-1062)', async () => {
    answer(true, h.tables.ticket_admissions[0])
    h.jar.set('tevd_lang', 'en')
    await actions.registerFree({ ...input, email: 'Ann@Example.com' })
    expect(h.tables.email_languages).toEqual([expect.objectContaining({ email: 'ann@example.com', lang: 'en' })])
  })

  it('shows nothing to someone who typed an address that already holds a paid place', async () => {
    answer(false, admission())
    expect(await actions.registerFree(input)).toEqual({ ok: true, admissionId: null, ready: false, mode: 'online' })
    expect(h.jar.size).toBe(0)
    expect(h.send).toHaveBeenCalledOnce()
  })

  it('shows a free online place again on screen, claiming this device only if unclaimed (2612-DEV-1022)', async () => {
    h.tables.ticket_passes[0].ticket_products = { kind: 'free_registration' }
    h.tables.ticket_admissions[0].ticket_passes = { status: 'active', ticket_products: { kind: 'free_registration' } }
    answer(false, admission())
    expect(await actions.registerFree(input)).toEqual({ ok: true, admissionId: A1, ready: true, mode: 'online' })
    expect([...h.jar.keys()]).toEqual([`tkt_${A1}`])
    expect(h.send).not.toHaveBeenCalled()
    // Another device: the place is already claimed, so no cookie here, and Join still works.
    h.jar.clear()
    expect(await actions.registerFree(input)).toEqual({ ok: true, admissionId: A1, ready: true, mode: 'online' })
    expect(h.jar.size).toBe(0)
    expect(await actions.joinAdmission({ admissionId: A1 })).toEqual({ ok: true, url: LINK })
  })

  it('still emails, not shows, a free in-person place typed again', async () => {
    h.tables.ticket_passes[0].ticket_products = { kind: 'free_registration' }
    answer(false, admission({ mode: 'in_person' }))
    expect(await actions.registerFree(input)).toEqual({ ok: true, admissionId: null, ready: false, mode: 'in_person' })
    expect(h.send).toHaveBeenCalledOnce()
  })

  it('keeps the place when Zoom fails', async () => {
    h.zoom.register.mockRejectedValue(new Error('down'))
    answer(true, h.tables.ticket_admissions[0])
    expect(await actions.registerFree(input)).toEqual({ ok: true, admissionId: A1, ready: false, mode: 'online' })
    expect(h.tables.ticket_admissions[0].status).toBe('pending_zoom')
  })

  it('says full', async () => {
    h.rpc.mockImplementation(async (name: string, args: unknown) =>
      name === 'register_free_admission' ? { data: null, error: { code: 'TK008', message: '' } } : h.rateLimit(name, args))
    expect(await actions.registerFree(input)).toEqual({ ok: false, code: 'full' })
    expect(h.zoom.register).not.toHaveBeenCalled()
  })

  it('registers a member as themself', async () => {
    h.userId = 'u1'
    h.tables.profiles = [{ id: 'p1', clerk_id: 'u1', first_name: 'Mem', last_name: 'Ber' }]
    answer(true, h.tables.ticket_admissions[0])
    await actions.registerFree({ ...input, email: 'victim@example.com' })
    const args = h.rpc.mock.calls.find(([name]) => name === 'register_free_admission')![1]
    expect(args).toMatchObject({ p_name: 'Mem Ber', p_email: 'member@example.com', p_profile_id: 'p1' })
  })

  it('refuses a paid event', async () => {
    h.tables.ticket_products[0].kind = 'single'
    expect(await actions.registerFree(input)).toEqual({ ok: false, code: 'not_ticketed' })
  })

  describe('share credit (2611-DEV-885)', () => {
    const TOKEN = 'tokTOKtokTOKtok12345_-'
    const linkCount = () => h.rpc.mock.calls.filter(([name]) => name === 'increment_share_link_click')
    const slotKeys = () => h.rpc.mock.calls.map(([, args]) => (args as Row | undefined)?.p_key).filter(Boolean)
    beforeEach(() => {
      h.tables.event_share_links = [
        { id: 'link-1', token: TOKEN, event_id: EV, revoked_at: null },
        { id: 'link-2', token: 'otherOTHERother123456', event_id: EV, revoked_at: null },
        { id: 'link-x', token: 'revokedREVOKED1234567', event_id: EV, revoked_at: iso(-60) },
      ]
    })

    it('credits the link and tells the sharer; opens are the beacon\'s, so no click is counted (2612-DEV-926)', async () => {
      answer(true, h.tables.ticket_admissions[0])
      expect(await actions.registerFree({ ...input, shareToken: TOKEN })).toMatchObject({ ok: true, admissionId: A1 })
      expect(h.tables.ticket_admissions[0].share_link_id).toBe('link-1')
      expect(linkCount()).toEqual([])
      // An event outside a series: no return count (2612-DEV-1029).
      expect(h.notify).toHaveBeenCalledWith('link-1', 'Ann Lee', null)
      // Its own throttle bucket, as on the guest form.
      expect(slotKeys()).toContain('guest-reg:link:link-1')
    })

    it('keeps the first link that brought the person', async () => {
      h.tables.ticket_admissions[0].share_link_id = 'link-2'
      answer(false, h.tables.ticket_admissions[0])
      await actions.registerFree({ ...input, shareToken: TOKEN })
      expect(h.tables.ticket_admissions[0].share_link_id).toBe('link-2')
      expect(linkCount()).toEqual([])
      expect(h.notify).not.toHaveBeenCalled()
    })

    it.each([
      ['a revoked link', 'revokedREVOKED1234567'],
      ['an unknown token', 'nobodyNOBODYnobody123'],
      ['a malformed token', 'not a token'],
    ])('credits nobody for %s, and still registers', async (_label, token) => {
      answer(true, h.tables.ticket_admissions[0])
      expect(await actions.registerFree({ ...input, shareToken: token })).toMatchObject({ ok: true, admissionId: A1 })
      expect(h.tables.ticket_admissions[0].share_link_id ?? null).toBeNull()
      expect(linkCount()).toEqual([])
      expect(slotKeys()).toContain(`guest-reg:event:${EV}`)
    })

    it('never fails the registration when crediting fails', async () => {
      h.rpc.mockImplementation(async (name: string, args: unknown) => {
        if (name === 'register_free_admission') return { data: { created: true, admission: h.tables.ticket_admissions[0] }, error: null }
        if (name === 'increment_share_link_click') return { data: null, error: { code: 'XX000', message: 'boom' } }
        return h.rateLimit(name, args)
      })
      expect(await actions.registerFree({ ...input, shareToken: TOKEN })).toMatchObject({ ok: true, admissionId: A1 })
    })
  })
})

describe('code', () => {
  const check = (code = CODE) => actions.checkCode({ eventId: EV, code })

  it('shows names and positions, never ids or links', async () => {
    h.tables.ticket_admissions = [admission()]
    const result = await check(' abcd2345 ')
    expect(result).toEqual({ ok: true, holderName: 'Ann', entriesLeft: 2, holderAdmitted: true, admitted: [{ position: 0, name: 'Ann' }] })
    expect(JSON.stringify(result)).not.toContain(A1)
    expect(JSON.stringify(result)).not.toContain('zoom')
  })

  it('blocks on the limit, and on a limiter error', async () => {
    h.rateLimit.mockReturnValue({ data: false, error: null })
    expect(await check()).toEqual({ ok: false, code: 'rate_limited' })
    h.rateLimit.mockReturnValue({ data: null, error: { code: 'XX000', message: 'down' } })
    expect(await check()).toEqual({ ok: false, code: 'rate_limited' })
  })

  it('limits per IP and per code, and the code is not in the key', async () => {
    await check()
    const keys = h.rateLimit.mock.calls.map(([, a]) => (a as { p_key: string }).p_key)
    expect(keys).toHaveLength(2)
    expect(keys[0]).toBe('ticket-code:ip:203.0.113.5')
    expect(keys.join()).not.toContain(CODE)
  })

  it('takes no code outside the window', async () => {
    Object.assign(h.tables.calendar_events[0], { start_time: iso(3 * 1440), end_time: iso(3 * 1440 + 60) })
    expect(await check()).toEqual({ ok: false, code: 'outside_window' })
    Object.assign(h.tables.calendar_events[0], { start_time: iso(-60), end_time: iso(-1) })
    expect(await check()).toEqual({ ok: false, code: 'outside_window' })
  })

  it('refuses a void pass', async () => {
    h.tables.ticket_passes[0].status = 'void'
    expect(await check()).toEqual({ ok: false, code: 'void' })
  })

  it('gives this device the holder only, and emails the guest', async () => {
    const pending = { status: 'pending_zoom', zoom_ref: null, zoom_join_link: null, zoom_attempts: 0 }
    const rows = [admission(pending), admission({ ...pending, id: A2, attendee_name: 'Bo', attendee_email: 'bo@example.com' })]
    h.rpc.mockImplementation(async (name: string, args: unknown) => {
      if (name !== 'redeem_pass_entries') return h.rateLimit(name, args)
      h.tables.ticket_admissions = rows
      return { data: rows.map((r) => ({ ...r })), error: null }
    })
    const guests = [{ name: 'Bo', email: 'bo@example.com' }]
    expect(await actions.redeemCode({ eventId: EV, code: CODE, includeHolder: true, guests }))
      .toEqual({ ok: true, admissionId: A1, ready: true, emailed: 1 })
    expect([...h.jar.keys()]).toEqual([`tkt_${A1}`])
    await runAfter()
    expect(h.send).toHaveBeenCalledOnce()
    expect(h.send.mock.calls[0][0].to).toBe('bo@example.com')
    expect(sentText()).not.toContain('zoom.example')
  })
})

describe('device', () => {
  beforeEach(() => {
    h.tables.ticket_admissions = [admission()]
  })

  it('first device wins; another needs the one-time code, which works once', async () => {
    expect((await actions.joinAdmission({ admissionId: A1 })).ok).toBe(true)
    const first = new Map(h.jar)
    h.jar.clear()
    expect(await actions.joinAdmission({ admissionId: A1 })).toEqual({ ok: false, code: 'other_device' })

    expect(await actions.requestDeviceCode({ admissionId: A1 })).toEqual({ ok: true })
    const code = oneTimeCode()
    const wrong = code === '000000' ? '000001' : '000000'
    expect(await actions.confirmDeviceCode({ admissionId: A1, code: wrong })).toEqual({ ok: false, code: 'not_found' })
    expect(await actions.confirmDeviceCode({ admissionId: A1, code })).toEqual({ ok: true })
    expect((await actions.joinAdmission({ admissionId: A1 })).ok).toBe(true)
    expect(await actions.confirmDeviceCode({ admissionId: A1, code })).toEqual({ ok: false, code: 'not_found' })

    // The old device lost it.
    h.jar.clear()
    for (const [k, v] of first) h.jar.set(k, v)
    expect(await actions.joinAdmission({ admissionId: A1 })).toEqual({ ok: false, code: 'other_device' })
  })

  it('lets a free place join from a second device without moving it (2612-DEV-1020)', async () => {
    h.tables.ticket_admissions[0].ticket_passes = { status: 'active', ticket_products: { kind: 'free_registration' } }
    expect((await actions.joinAdmission({ admissionId: A1 })).ok).toBe(true)
    const first = new Map(h.jar)
    const claimed = h.tables.ticket_admissions[0].device_token_hash
    h.jar.clear()
    expect(await actions.joinAdmission({ admissionId: A1 })).toEqual({ ok: true, url: LINK })
    expect(h.jar.size).toBe(0)
    expect(h.tables.ticket_admissions[0].device_token_hash).toBe(claimed)
    for (const [k, v] of first) h.jar.set(k, v)
    expect(await heldAdmissions(createServiceClient(), EV)).toEqual([{ id: A1, name: 'Ann', voided: false }])
  })

  it('refuses an expired code and one for another place', async () => {
    h.tables.ticket_admissions.push(admission({ id: A2 }))
    await actions.requestDeviceCode({ admissionId: A1 })
    expect(await actions.confirmDeviceCode({ admissionId: A2, code: oneTimeCode() })).toEqual({ ok: false, code: 'not_found' })
    h.tables.ticket_device_codes[0].expires_at = iso(-1)
    expect(await actions.confirmDeviceCode({ admissionId: A1, code: oneTimeCode() })).toEqual({ ok: false, code: 'not_found' })
  })

  it('limits guesses', async () => {
    h.rateLimit.mockReturnValue({ data: false, error: null })
    expect(await actions.confirmDeviceCode({ admissionId: A1, code: '123456' })).toEqual({ ok: false, code: 'rate_limited' })
  })

  it('from the code screen, only the place owner gets the code and nobody is moved without it', async () => {
    expect(await actions.requestDeviceCodeByPosition({ eventId: EV, code: CODE, position: 0 })).toEqual({ ok: true })
    expect(h.send.mock.calls[0][0].to).toBe('ann@example.com')
    expect(await actions.requestDeviceCodeByPosition({ eventId: EV, code: CODE, position: 7 })).toEqual({ ok: false, code: 'not_found' })
    expect(await actions.confirmDeviceCodeByPosition({ eventId: EV, code: CODE, position: 0, oneTimeCode: oneTimeCode() }))
      .toEqual({ ok: true, admissionId: A1 })
  })

  it('ignores a tampered cookie', async () => {
    h.tables.ticket_admissions[0].device_token_hash = sha('real')
    const held = () => heldAdmissions(createServiceClient(), EV)
    h.jar.set(`tkt_${A1}`, 'forged')
    expect(await held()).toEqual([])
    // The stored hash itself is not a token.
    h.jar.set(`tkt_${A1}`, sha('real'))
    expect(await held()).toEqual([])
    expect(await actions.joinAdmission({ admissionId: A1 })).toEqual({ ok: false, code: 'other_device' })
    h.jar.set(`tkt_${A1}`, 'real')
    expect(await held()).toEqual([{ id: A1, name: 'Ann', voided: false }])
  })

  it.each([
    ['revoked', { status: 'revoked' }, 'not_found'],
    ['void pass', { ticket_passes: { status: 'void' } }, 'void'],
  ])('gives no link: %s', async (_label, over, code) => {
    h.tables.ticket_admissions = [admission(over)]
    expect(await actions.joinAdmission({ admissionId: A1 })).toEqual({ ok: false, code })
  })

  it('records the first press of Join, once (2611-DEV-885)', async () => {
    h.tables.ticket_admissions = [admission()]
    expect(h.tables.ticket_admissions[0].join_clicked_at ?? null).toBeNull()
    expect(await actions.joinAdmission({ admissionId: A1 })).toEqual({ ok: true, url: LINK })
    const first = h.tables.ticket_admissions[0].join_clicked_at
    expect(first).toEqual(expect.any(String))
    await new Promise((r) => setTimeout(r, 5))
    await actions.joinAdmission({ admissionId: A1 })
    expect(h.tables.ticket_admissions[0].join_clicked_at).toBe(first)
  })

  it('records no press when no link is given', async () => {
    h.tables.ticket_admissions = [admission({ status: 'revoked' })]
    await actions.joinAdmission({ admissionId: A1 })
    expect(h.tables.ticket_admissions[0].join_clicked_at ?? null).toBeNull()
  })

  it('gives no link once cancelled or over', async () => {
    h.tables.calendar_events[0].tickets_cancelled_at = iso(-1)
    expect(await actions.joinAdmission({ admissionId: A1 })).toEqual({ ok: false, code: 'cancelled' })
    Object.assign(h.tables.calendar_events[0], { tickets_cancelled_at: null, end_time: iso(-1) })
    expect(await actions.joinAdmission({ admissionId: A1 })).toEqual({ ok: false, code: 'outside_window' })
  })
})

describe('interested in joining (2607-DEV-593)', () => {
  const TOKEN = 'device-token-1'
  const hold = () => h.jar.set(`tkt_${A1}`, TOKEN)
  beforeEach(() => {
    h.tables.ticket_admissions = [admission({ share_link_id: 'link-1', device_token_hash: sha(TOKEN), join_interest_at: null })]
    hold()
  })

  it('stamps once and tells the sharer once', async () => {
    expect(await actions.expressJoinInterest({ admissionId: A1 })).toEqual({ ok: true })
    const first = h.tables.ticket_admissions[0].join_interest_at
    expect(first).toEqual(expect.any(String))
    expect(h.interest).toHaveBeenCalledExactlyOnceWith('link-1', 'Ann')

    expect(await actions.expressJoinInterest({ admissionId: A1 })).toEqual({ ok: true })
    expect(h.tables.ticket_admissions[0].join_interest_at).toBe(first)
    expect(h.interest).toHaveBeenCalledOnce()
  })

  it('uses the link of the order behind the pass when the place has none', async () => {
    h.tables.ticket_admissions[0].share_link_id = null
    h.tables.ticket_passes[0].ticket_orders = { share_link_id: 'link-order' }
    expect(await actions.expressJoinInterest({ admissionId: A1 })).toEqual({ ok: true })
    expect(h.interest).toHaveBeenCalledWith('link-order', 'Ann')
  })

  it('refuses a place nobody shared', async () => {
    h.tables.ticket_admissions[0].share_link_id = null
    expect(await actions.expressJoinInterest({ admissionId: A1 })).toEqual({ ok: false, code: 'not_found' })
    expect(h.tables.ticket_admissions[0].join_interest_at).toBeNull()
    expect(h.interest).not.toHaveBeenCalled()
  })

  it('refuses another device: an emailed or forwarded link cannot speak for the guest', async () => {
    h.jar.clear()
    expect(await actions.expressJoinInterest({ admissionId: A1 })).toEqual({ ok: false, code: 'other_device' })
    h.jar.set(`tkt_${A1}`, 'someone-else')
    expect(await actions.expressJoinInterest({ admissionId: A1 })).toEqual({ ok: false, code: 'other_device' })
    expect(h.interest).not.toHaveBeenCalled()
  })

  it('is offered only between the start and the end, and not on a cancelled event', async () => {
    h.tables.calendar_events[0].start_time = iso(10)
    expect(await actions.expressJoinInterest({ admissionId: A1 })).toEqual({ ok: false, code: 'outside_window' })
    Object.assign(h.tables.calendar_events[0], { start_time: iso(-90), end_time: iso(-1) })
    expect(await actions.expressJoinInterest({ admissionId: A1 })).toEqual({ ok: false, code: 'outside_window' })
    Object.assign(h.tables.calendar_events[0], { end_time: iso(60), cancelled_at: iso(-1) })
    expect(await actions.expressJoinInterest({ admissionId: A1 })).toEqual({ ok: false, code: 'cancelled' })
    expect(h.interest).not.toHaveBeenCalled()
  })

  it('refuses a revoked place and a malformed id', async () => {
    h.tables.ticket_admissions[0].status = 'revoked'
    expect(await actions.expressJoinInterest({ admissionId: A1 })).toEqual({ ok: false, code: 'not_found' })
    expect(await actions.expressJoinInterest({ admissionId: 'nope' })).toEqual({ ok: false, code: 'not_found' })
  })
})

describe('lost code', () => {
  it('answers the same and sends only to a known address', async () => {
    const known = await actions.resendPasses({ email: 'ANN@example.com' })
    expect(h.send).not.toHaveBeenCalled()
    await runAfter()
    expect(h.send).toHaveBeenCalledOnce()
    expect(h.send.mock.calls[0][0].to).toBe('ann@example.com')
    expect(await actions.resendPasses({ email: 'nobody@example.com' })).toEqual(known)
    expect(await actions.resendPasses({ email: 'not an email' })).toEqual(known)
    await runAfter()
    expect(h.send).toHaveBeenCalledOnce()
  })

  it('sends nothing over the limit', async () => {
    h.rateLimit.mockReturnValue({ data: false, error: null })
    expect(await actions.resendPasses({ email: 'ann@example.com' })).toEqual({ ok: true })
    await runAfter()
    expect(h.send).not.toHaveBeenCalled()
  })
})

describe('releaseLeft', () => {
  const run = () => releaseLeft({ supabase: createServiceClient(), zoom: h.zoom })
  const left = (over: Row = {}) => admission({ attended_online_at: iso(-30), zoom_left_at: iso(-11), device_token_hash: sha('t'), ...over })

  it('ends the link, and Join on the same device gives a new one', async () => {
    h.tables.ticket_admissions = [left()]
    expect(await run()).toEqual({ released: 1 })
    expect(h.zoom.cancel).toHaveBeenCalledWith({ eventId: EV, ref: 'r1' })
    expect(h.tables.ticket_admissions[0]).toMatchObject({ status: 'pending_zoom', zoom_ref: null, zoom_join_link: null })
    h.jar.set(`tkt_${A1}`, 't')
    expect((await actions.joinAdmission({ admissionId: A1 })).ok).toBe(true)
    expect(h.tables.ticket_admissions[0]).toMatchObject({ status: 'active', zoom_ref: 'r2' })
  })

  it.each([
    ['within the grace period', { zoom_left_at: iso(-5) }],
    ['still inside', { zoom_left_at: null }],
    ['no attempt left', { zoom_attempts: 2 }],
    ['never attended', { attended_online_at: null }],
  ])('leaves alone: %s', async (_label, over) => {
    h.tables.ticket_admissions = [left(over)]
    expect(await run()).toEqual({ released: 0 })
    expect(h.zoom.cancel).not.toHaveBeenCalled()
  })

  it('puts the link back when Zoom fails', async () => {
    h.zoom.cancel.mockRejectedValue(new Error('down'))
    h.tables.ticket_admissions = [left()]
    expect(await run()).toEqual({ released: 0 })
    expect(h.tables.ticket_admissions[0]).toMatchObject({ status: 'active', zoom_ref: 'r1', zoom_join_link: LINK })
  })
})

describe('my place (2611-DEV-903)', () => {
  const NEW = 'ann.b@example.com'
  beforeEach(async () => {
    h.tables.calendar_events[0].start_time = iso(30)
    h.tables.ticket_admissions = [admission()]
    h.tables.ticket_audit = []
    // This device holds the place.
    expect((await actions.joinAdmission({ admissionId: A1 })).ok).toBe(true)
    h.send.mockClear()
  })

  it('refuses every action from a device that does not hold the place', async () => {
    h.jar.clear()
    expect(await actions.resendMyLink({ admissionId: A1 })).toEqual({ ok: false, code: 'not_found' })
    expect(await actions.fixMyEmail({ admissionId: A1, email: NEW })).toEqual({ ok: false, code: 'not_found' })
    expect(await actions.cancelMyPlace({ admissionId: A1 })).toEqual({ ok: false, code: 'not_found' })
    expect(h.send).not.toHaveBeenCalled()
    expect(h.tables.ticket_admissions[0].status).toBe('active')
  })

  it('a refunded ticket changes nothing, and its place is marked void (2612-DEV-1051)', async () => {
    h.tables.ticket_admissions[0].ticket_passes = { status: 'void' }
    h.zoom.register.mockClear()
    for (const result of [
      await actions.resendMyLink({ admissionId: A1 }),
      await actions.fixMyEmail({ admissionId: A1, email: NEW }),
      await actions.switchMyMode({ admissionId: A1, to: 'in_person' }),
      await actions.cancelMyPlace({ admissionId: A1 }),
    ]) expect(result).toEqual({ ok: false, code: 'not_found' })
    expect(h.send).not.toHaveBeenCalled()
    expect(h.zoom.register).not.toHaveBeenCalled()
    expect(h.tables.ticket_admissions[0]).toMatchObject({ status: 'active', mode: 'online' })
    expect(await heldAdmissions(createServiceClient(), EV)).toEqual([{ id: A1, name: 'Ann', voided: true }])
  })

  it('resends the link to the address on the place, within the email limit', async () => {
    expect(await actions.resendMyLink({ admissionId: A1 })).toEqual({ ok: true, emailed: true })
    expect(h.send.mock.calls[0][0].to).toBe('ann@example.com')
    h.rateLimit.mockReturnValue({ data: false, error: null })
    expect(await actions.resendMyLink({ admissionId: A1 })).toEqual({ ok: false, code: 'rate_limited' })
  })

  it('corrects the email: re-registers in Zoom, keeps the place on this device, audits with no actor', async () => {
    expect(await actions.fixMyEmail({ admissionId: A1, email: ' Ann.B@Example.com ' })).toEqual({ ok: true, emailed: true })
    expect(h.zoom.cancel).toHaveBeenCalledWith({ eventId: EV, ref: 'r1' })
    expect(h.zoom.register).toHaveBeenCalled()
    const row = h.tables.ticket_admissions[0]
    expect(row).toMatchObject({ attendee_email: NEW, status: 'active', zoom_attempts: 2 })
    expect(h.tables.ticket_audit[0]).toMatchObject({ actor_profile_id: null, action: 'correct_admission_email' })
    await runAfter()
    expect(sentText()).toContain(NEW)
    // Still held here, so the attendee can keep managing it.
    expect((await actions.resendMyLink({ admissionId: A1 })).ok).toBe(true)
    // The self-service budget is the attendee's two Zoom attempts.
    expect(await actions.fixMyEmail({ admissionId: A1, email: 'ann.c@example.com' })).toEqual({ ok: false, code: 'attempts_used' })
  })

  it('does not correct the email once the event has started, or to a bad address', async () => {
    expect(await actions.fixMyEmail({ admissionId: A1, email: 'not-an-email' })).toEqual({ ok: false, code: 'invalid_input' })
    h.tables.calendar_events[0].start_time = iso(-1)
    expect(await actions.fixMyEmail({ admissionId: A1, email: NEW })).toEqual({ ok: false, code: 'outside_window' })
    expect(h.zoom.cancel).not.toHaveBeenCalled()
  })

  it('cancels the place and frees it in Zoom', async () => {
    expect(await actions.cancelMyPlace({ admissionId: A1 })).toEqual({ ok: true })
    expect(h.tables.ticket_admissions[0]).toMatchObject({ status: 'revoked', zoom_join_link: null, device_token_hash: null, zoom_ref: null })
    expect(h.tables.ticket_admissions[0]).toMatchObject({ cancelled_at: expect.any(String), cancelled_by: null })
    expect(h.zoom.cancel).toHaveBeenCalledWith({ eventId: EV, ref: 'r1' })
    expect(await actions.cancelMyPlace({ admissionId: A1 })).toEqual({ ok: false, code: 'not_found' })
  })
})
