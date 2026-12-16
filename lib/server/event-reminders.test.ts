import { beforeEach, describe, expect, it, vi } from 'vitest'

// 2612-DEV-1064: who is reminded, in which language, and what happens to the queue row.
const h = vi.hoisted(() => ({ send: vi.fn(), tables: {} as Record<string, Record<string, unknown>[]>, claimed: [] as object[], updates: [] as Record<string, unknown>[] }))
vi.mock('@/lib/email/send', () => ({ sendTransactionalEmail: h.send }))
vi.mock('@/lib/utils/base-url', () => ({ getBaseUrl: async () => 'https://portal.example' }))

import { sendEventReminders } from './event-reminders'

const db = {
  rpc: async (name: string) => ({ data: name === 'claim_due_reminders' ? h.claimed : null, error: null }),
  from: (table: string) => {
    let rows = h.tables[table] ?? []
    const q = {
      select: () => q, order: () => q, limit: () => q,
      eq: (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === v); return q },
      in: async (k: string, v: unknown[]) => ({ data: rows.filter((r) => v.includes(r[k])), error: null }),
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      update: (patch: Record<string, unknown>) => ({ eq: async () => { h.updates.push(patch); return { error: null } } }),
    }
    return q
  },
} as unknown as Parameters<typeof sendEventReminders>[0]

const item = (over: object = {}) => ({
  id: 'q1', type: 'event_reminder_1h', admission_id: 'a1', event_id: 'e1', attempts: 1, max_attempts: 3, payload: { email: 'ann@example.com' }, ...over,
})
const event = (over: object = {}) => ({
  id: 'e1', title: 'Среща', start_time: '2099-12-22T17:30:00Z', end_time: '2099-12-22T18:30:00Z', source: 'zoom', zoom_event_ref: 'w',
  meeting_url: 'https://zoom.us/j/1', location: 'ул. Примерна 1', in_person_capacity: 30, cancelled_at: null, tickets_cancelled_at: null, ...over,
})
const place = (over: object = {}) => ({ id: 'a1', status: 'active', mode: 'online', ticket_passes: { status: 'active', qr_token: 'tok' }, ...over })
const run = () => sendEventReminders(db, 0)
type Mail = { to: string; subject: string; html: string; queueId: string; admissionId: string; attachments?: unknown[] }
const mail = () => h.send.mock.calls[0][0] as Mail

beforeEach(() => {
  h.send.mockReset().mockResolvedValue({ sent: true })
  h.claimed = [item()]
  h.updates = []
  h.tables = { calendar_events: [event()], ticket_admissions: [place()], notification_delivery_log: [], email_languages: [] }
})

describe('the reminder', () => {
  it('online: the portal link, never the meeting link, and no QR code', async () => {
    expect(await run()).toEqual({ sent: 1, skipped: 0, failed: 0 })
    expect(mail()).toMatchObject({ to: 'ann@example.com', subject: 'Днес в 19:30: Среща', queueId: 'q1', admissionId: 'a1', attachments: undefined })
    expect(mail().html).toContain('href="https://portal.example/events/e1/join?a=a1"')
    expect(mail().html).not.toMatch(/zoom\.us|cid:/)
    expect(h.updates).toEqual([expect.objectContaining({ status: 'sent', last_error: null })])
  })
  it('in person: the address and the QR code, and no link to join', async () => {
    h.tables.ticket_admissions = [place({ mode: 'in_person' })]
    await run()
    expect(mail().html).toContain('ул. Примерна 1')
    expect(mail().html).toContain('cid:ticket-qr')
    expect(mail().html).not.toContain('/join')
    expect(mail().attachments).toHaveLength(1)
  })
  it('is in the language the person uses', async () => {
    h.tables.email_languages = [{ email: 'ann@example.com', lang: 'en' }]
    await run()
    expect(mail().subject).toBe('Today at 19:30: Среща')
  })
})

describe('sends nothing, and does not try again', () => {
  it.each([
    ['a cancelled event', 'calendar_events', event({ cancelled_at: 'x' })],
    ['an event whose tickets were cancelled', 'calendar_events', event({ tickets_cancelled_at: 'x' })],
    ['an event that is over', 'calendar_events', event({ end_time: '2020-01-01T00:00:00Z' })],
    ['a place that ended', 'ticket_admissions', place({ status: 'revoked' })],
    ['a void ticket', 'ticket_admissions', place({ ticket_passes: { status: 'void', qr_token: 'tok' } })],
    ['an address that bounced', 'notification_delivery_log', { id: 'l1', admission_id: 'a1', bounced_at: 'x' }],
    ['one that already left', 'notification_delivery_log', { id: 'l1', queue_id: 'q1', status: 'sent' }],
  ])('%s', async (_label, table, row) => {
    h.tables[table] = [row]
    expect(await run()).toEqual({ sent: 0, skipped: 1, failed: 0 })
    expect(h.send).not.toHaveBeenCalled()
    expect(h.updates[0].status).toBe('sent')
  })
})

describe('a failure', () => {
  it('is tried again later, and does not stop the next person', async () => {
    h.claimed = [item(), item({ id: 'q2' })]
    h.send.mockResolvedValueOnce({ sent: false, error: 'Too many requests' })
    expect(await run()).toEqual({ sent: 1, skipped: 0, failed: 1 })
    expect(h.updates[0]).toMatchObject({ status: 'failed', last_error: 'Too many requests' })
    expect(Date.parse(h.updates[0].send_at as string)).toBeGreaterThan(Date.now())
  })
  it('is final after the last attempt', async () => {
    h.claimed = [item({ attempts: 3 })]
    h.send.mockResolvedValue({ sent: false, error: 'no' })
    await run()
    expect(h.updates[0].status).toBe('permanently_failed')
  })
})
