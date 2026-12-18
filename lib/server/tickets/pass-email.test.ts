import { beforeEach, describe, expect, it, vi } from 'vitest'

// 2612-DEV-1063: what the ticket email says for each kind of ticket and event.
const h = vi.hoisted(() => ({ send: vi.fn(), tables: {} as Record<string, Record<string, unknown>[]> }))
vi.mock('@/lib/email/send', () => ({ sendTransactionalEmail: h.send }))
vi.mock('@/lib/utils/base-url', () => ({ getBaseUrl: async () => 'https://portal.example' }))

import { sendPassCopy } from './pass-email'
import type { TicketPass } from './passes'

const db = {
  from: (table: string) => {
    let rows = h.tables[table] ?? []
    const q = {
      select: () => q, order: () => q, limit: () => q,
      eq: (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === v); return q },
      is: (k: string, v: unknown) => { rows = rows.filter((r) => (r[k] ?? null) === v); return q },
      gt: () => q,
      in: async (k: string, v: unknown[]) => ({ data: rows.filter((r) => v.includes(r[k])), error: null }),
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    }
    return q
  },
} as unknown as Parameters<typeof sendPassCopy>[0]

const pass = (over: object = {}) => ({
  id: 'pass1', product_id: 'p1', order_id: 'o1', order_seq: 1, holder_email: 'ann@example.com', holder_name: 'Ann', unlock_code: 'ABCD2345',
  qr_token: 'tok', entries_total: 1, expires_at: '2027-02-01T12:00:00Z', status: 'active', ...over,
}) as unknown as TicketPass
const event = (over: object = {}) => ({
  id: 'e1', title: 'Среща', start_time: '2026-12-22T17:30:00Z', source: 'portal', zoom_event_ref: 'w', meeting_url: null, location: 'ул. Примерна 1', in_person_capacity: 30, ...over,
})
const online = { location: null, in_person_capacity: null }
const room = { zoom_event_ref: null }
const sent = async (p = pass(), opts: Parameters<typeof sendPassCopy>[2] = {}) => {
  await sendPassCopy(db, p, opts)
  const mail = h.send.mock.calls[0][0] as { subject: string; html: string; attachments?: unknown[] }
  return { ...mail, qr: mail.html.includes('cid:ticket-qr'), files: mail.attachments?.length ?? 0 }
}

beforeEach(() => {
  h.send.mockReset().mockResolvedValue({ sent: true })
  h.tables = {
    ticket_products: [{ id: 'p1', kind: 'single', event_id: 'e1', series_key: null }],
    ticket_orders: [{ id: 'o1', quantity: 1, buyer_email: 'ann@example.com' }],
    calendar_events: [event()],
    ticket_admissions: [],
  }
})

describe('the ticket email', () => {
  it('names the event, and both ways in when it has both', async () => {
    const m = await sent()
    expect(m.subject).toBe('Вашият билет: Среща, 22.12')
    for (const text of ['Онлайн или на място: ул. Примерна 1', 'ABCD2345', 'href="https://portal.example/events/e1/join"']) expect(m.html).toContain(text)
    expect([m.qr, m.files]).toEqual([true, 1])
    // For this event only: no "valid through".
    expect(m.html).not.toContain('валиден до')
  })
  it('online only: no QR code and nothing about a door', async () => {
    h.tables.calendar_events = [event(online)]
    const m = await sent()
    expect(m.html).not.toMatch(/QR|на входа/)
    expect([m.qr, m.files]).toEqual([false, 0])
  })
  it('in person only: the QR code and no join button', async () => {
    h.tables.calendar_events = [event(room)]
    const m = await sent()
    expect(m.html).not.toMatch(/\/join|онлайн/i)
    expect(m.qr).toBe(true)
    expect(m.html).toContain('ABCD2345')
  })
  // 2612-DEV-1078: a single bought with a held place says only how it was bought.
  it('a single held for the room: the QR code and no join button, on an event with both', async () => {
    const m = await sent(pass({ hold_event_id: 'e1', hold_mode: 'in_person' }))
    expect(m.html).not.toMatch(/\/join|онлайн/i)
    expect(m.qr).toBe(true)
  })
  it('a single held online: no QR code, on an event with both', async () => {
    const m = await sent(pass({ hold_event_id: 'e1', hold_mode: 'online' }))
    expect(m.html).toContain('href="https://portal.example/events/e1/join"')
    expect(m.html).not.toMatch(/QR|на входа/)
  })
  it('several events: says how many and until when, and keeps both ways in', async () => {
    h.tables.ticket_products = [{ id: 'p1', kind: 'pack', event_id: null, series_key: 'tue' }]
    h.tables.calendar_events = [event({ ...online, series_key: 'tue', start_time: '2026-12-22T17:30:00Z' })]
    const m = await sent(pass({ entries_total: 5 }), { eventId: 'e1' })
    expect(m.subject).toBe('Вашият билет за 5 събития')
    for (const text of ['Най-близкото събитие', 'валиден до 01.02.2027']) expect(m.html).toContain(text)
    expect(m.qr).toBe(true)
  })
  it('a meeting link typed as the location never reaches the email', async () => {
    h.tables.calendar_events = [event({ location: 'https://zoom.us/j/123' })]
    expect((await sent()).html).not.toContain('zoom.us')
  })
})

describe('a free place', () => {
  beforeEach(() => {
    h.tables.ticket_products = [{ id: 'p1', kind: 'free_registration', event_id: 'e1', series_key: null }]
  })
  it.each([
    ['in person: the QR code, no code and no link', 'in_person', true, []],
    ['online: its own link, no code and no QR code', 'online', false, ['/events/e1/join?a=a1']],
  ])('%s', async (_label, mode, qr, links) => {
    h.tables.ticket_admissions = [{ id: 'a1', pass_id: 'pass1', event_id: 'e1', mode, cancelled_at: null }]
    const m = await sent(pass({ order_id: null }))
    expect(m.subject).toBe('Запазихме ви място: Среща, 22.12')
    expect(m.html).not.toContain('ABCD2345')
    expect(m.html).not.toContain('възстановяване')
    expect(m.qr).toBe(qr)
    expect([...m.html.matchAll(/portal\.example(\/events[^"]+)"/g)].map((x) => x[1])).toEqual(links)
  })
})
