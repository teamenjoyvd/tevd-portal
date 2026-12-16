/**
 * 2611-DEV-826: the event-cancellations job, against an in-memory stand-in for
 * the PostgREST calls it makes. isTicketedEvent and cancelSession are mocked;
 * their own rules are tested where they live.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SendEmailPayload } from '@/lib/email/send'

const ticketed = vi.fn(async (..._args: unknown[]) => false)
const cancelSession = vi.fn(async (..._args: unknown[]) => ({ zoomFailed: 0 }))
vi.mock('@/lib/server/meeting-url-visibility', () => ({ isTicketedEvent: (...a: unknown[]) => ticketed(...a) }))
vi.mock('@/lib/server/tickets/admin', () => ({ cancelSession: (...a: unknown[]) => cancelSession(...a) }))
vi.mock('@/lib/email/templates/render', () => ({ renderEmailTemplate: async () => '<html/>' }))
vi.mock('@/lib/email/send', () => ({ sendTransactionalEmail: vi.fn() }))

const { cancelAudience, finaliseCancellations, MAX_ATTEMPTS } = await import('./event-cancellations')

type Row = Record<string, unknown>
let db: Record<string, Row[]>

/** Just enough of supabase-js: filters, select, update, delete, insert, upsert. */
function table(name: string) {
  const filters: ((r: Row) => boolean)[] = []
  let op: 'select' | 'update' | 'delete' | 'insert' | 'upsert' = 'select'
  let patch: Row | Row[] = {}
  let limit = Infinity
  let single = false
  const rows = () => (db[name] ??= [])
  const q: Record<string, unknown> = {
    select: () => q,
    eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), q),
    is: (c: string, v: unknown) => (filters.push((r) => (r[c] ?? null) === v), q),
    not: (c: string, _op: string, v: unknown) => (filters.push((r) => (r[c] ?? null) !== v), q),
    lte: (c: string, v: string) => (filters.push((r) => String(r[c]) <= v), q),
    lt: (c: string, v: string) => (filters.push((r) => String(r[c]) < v), q),
    in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), q),
    or: (expr: string) => {
      const parts = expr.split(',').map((p) => p.split('.eq.'))
      filters.push((r) => parts.some(([c, v]) => String(r[c]) === v))
      return q
    },
    order: () => q,
    limit: (n: number) => ((limit = n), q),
    maybeSingle: () => ((single = true), q),
    single: () => ((single = true), q),
    update: (p: Row) => ((op = 'update'), (patch = p), q),
    delete: () => ((op = 'delete'), q),
    insert: (p: Row | Row[]) => ((op = 'insert'), (patch = p), q),
    upsert: (p: Row) => ((op = 'upsert'), (patch = p), q),
    then: (resolve: (v: unknown) => void) => {
      const hit = rows().filter((r) => filters.every((f) => f(r)))
      const data: unknown = hit
      if (op === 'update') hit.forEach((r) => Object.assign(r, patch))
      if (op === 'delete') db[name] = rows().filter((r) => !hit.includes(r))
      if (op === 'insert') rows().push(...(Array.isArray(patch) ? patch : [patch]).map((r) => ({ ...r })))
      if (op === 'upsert') {
        const p = patch as Row
        const old = rows().find((r) => r.event_id === p.event_id && r.recipient === p.recipient)
        if (old) Object.assign(old, p)
        else rows().push({ ...p })
      }
      const list = (data as Row[]).slice(0, limit)
      resolve({ data: single ? (list[0] ?? null) : list, error: null })
    },
  }
  return q
}
let attachments = { guests: 0, role_holders: 0, ticket_rows: 0 }
const supabase = {
  from: table,
  rpc: async () => ({ data: [attachments], error: null }),
} as never
const zoom = {} as never

const PAST = new Date(Date.now() - 60_000).toISOString()
const FUTURE = new Date(Date.now() + 3_600_000).toISOString()
const START = new Date(Date.now() + 86_400_000).toISOString()
const END = new Date(Date.now() + 90_000_000).toISOString()

function event(over: Row = {}): Row {
  return {
    id: 'e1', title: 'Monday Training', start_time: START, end_time: END, source: 'portal', series_key: null,
    tickets_cancelled_at: null, cancelled_at: PAST, cancel_finalise_at: PAST, cancel_finalised_at: null, ...over,
  }
}

vi.mock('@/lib/utils/base-url', () => ({ getBaseUrl: async () => 'https://portal.example' }))

let sent: SendEmailPayload[]
let failFor: Set<string>
const send = vi.fn(async (p: SendEmailPayload) => {
  sent.push(p)
  return failFor.has(p.to) ? { sent: false as const, error: 'bounced' } : { sent: true as const }
})
const run = () => finaliseCancellations({ supabase, zoom, send })

beforeEach(() => {
  sent = []
  failFor = new Set()
  ticketed.mockResolvedValue(false)
  cancelSession.mockClear()
  db = {
    calendar_events: [event()],
    event_role_requests: [
      { event_id: 'e1', profile_id: 'r1', status: 'approved', cancelled_at: null, profiles: { first_name: 'Rob', contact_email: 'rob@example.com' } },
      { event_id: 'e1', profile_id: 'r2', status: 'denied', cancelled_at: null, profiles: { first_name: 'Den', contact_email: 'den@example.com' } },
    ],
    notification_queue: [
      { id: 'q1', event_id: 'e1', status: 'pending' },
      { id: 'q2', event_id: 'e1', status: 'sent' },
      { id: 'q3', event_id: 'other', status: 'pending' },
    ],
    member_notifications: [],
    event_cancel_notices: [],
    // 2612-DEV-934: every registration is a free place (guest_registrations is frozen).
    ticket_products: [{ id: 'free', kind: 'free_registration', event_id: 'e1', series_key: null, validity_days: null }],
    ticket_passes: [
      { id: 'g1', product_id: 'free', holder_email: 'guest@example.com', holder_name: 'Gina', holder_profile_id: null, status: 'active', expires_at: END, created_at: PAST },
      { id: 'g2', product_id: 'free', holder_email: 'gone@example.com', holder_name: 'Gone', holder_profile_id: null, status: 'active', expires_at: END, created_at: PAST },
      { id: 'g3', product_id: 'free', holder_email: 'mia@example.com', holder_name: 'Mia', holder_profile_id: 'm1', status: 'active', expires_at: END, created_at: PAST },
    ],
    ticket_admissions: [
      { event_id: 'e1', pass_id: 'g1', cancelled_at: null },
      { event_id: 'e1', pass_id: 'g2', cancelled_at: PAST },
      { event_id: 'e1', pass_id: 'g3', cancelled_at: null },
    ],
  }
})

describe('finaliseCancellations', () => {
  it('tells each attached person once, drops pending reminders, and finalises', async () => {
    expect(await run()).toEqual({ finalised: 1, pending: 0, failed: [] })
    expect(sent.map((p) => p.to).sort()).toEqual(['guest@example.com', 'mia@example.com', 'rob@example.com'])
    expect(sent.find((p) => p.to === 'rob@example.com')?.template).toBe('event_cancelled_notice')
    expect(sent.find((p) => p.to === 'guest@example.com')?.subject).toMatch(/^Отменено събитие: Monday Training, \d\d\.\d\d$/)
    expect(db.member_notifications.map((n) => n.profile_id).sort()).toEqual(['m1', 'r1'])
    expect(db.member_notifications.every((n) => n.type === 'event_cancelled')).toBe(true)
    expect(db.notification_queue.map((q) => q.id).sort()).toEqual(['q2', 'q3'])
    expect(db.calendar_events[0].cancel_finalised_at).not.toBeNull()
    expect(cancelSession).not.toHaveBeenCalled()
  })

  it('a re-run sends nothing', async () => {
    await run()
    sent = []
    expect(await run()).toEqual({ finalised: 0, pending: 0, failed: [] })
    expect(sent).toEqual([])
    expect(db.member_notifications).toHaveLength(2)
  })

  it('a failed send is retried alone, and the event waits for it', async () => {
    failFor.add('rob@example.com')
    expect(await run()).toEqual({ finalised: 0, pending: 1, failed: [] })
    expect(db.calendar_events[0].cancel_finalised_at).toBeNull()
    expect(db.notification_queue.some((q) => q.id === 'q1')).toBe(true)

    failFor.clear()
    sent = []
    db.calendar_events[0].cancel_finalise_at = PAST // the lease ran out
    expect(await run()).toEqual({ finalised: 1, pending: 0, failed: [] })
    expect(sent.map((p) => p.to)).toEqual(['rob@example.com'])
  })

  it(`stops trying an address after ${MAX_ATTEMPTS} failures and leaves the event for the admin`, async () => {
    failFor.add('rob@example.com')
    for (let i = 0; i < MAX_ATTEMPTS + 2; i++) {
      db.calendar_events[0].cancel_finalise_at = PAST
      await run()
    }
    expect(sent.filter((p) => p.to === 'rob@example.com')).toHaveLength(MAX_ATTEMPTS)
    expect(db.calendar_events[0].cancel_finalised_at).toBeNull()
  })

  it('a ticketed event runs cancelSession first and tells each pass holder what it means', async () => {
    ticketed.mockResolvedValue(true)
    db.calendar_events = [event({ source: 'zoom', series_key: 'monday' })]
    db.ticket_products = [
      { id: 'series', event_id: null, series_key: 'monday', validity_days: 30 },
      { id: 'single', event_id: 'e1', series_key: null, validity_days: null },
      { id: 'tuesday', event_id: null, series_key: 'tuesday', validity_days: 30 },
      { id: 'free', kind: 'free_registration', event_id: 'e1', series_key: null, validity_days: null },
    ]
    db.ticket_passes = [
      { product_id: 'series', holder_email: 'pass@example.com', holder_name: 'Pat', status: 'active', expires_at: END, created_at: PAST },
      { product_id: 'series', holder_email: 'old@example.com', holder_name: 'Old', status: 'active', expires_at: PAST, created_at: PAST },
      { product_id: 'single', holder_email: 'one@example.com', holder_name: 'Una', status: 'active', expires_at: END, created_at: PAST },
      { product_id: 'single', holder_email: 'void@example.com', holder_name: 'Vic', status: 'void', expires_at: END, created_at: PAST },
      { product_id: 'tuesday', holder_email: 'tue@example.com', holder_name: 'Tue', status: 'active', expires_at: END, created_at: PAST },
      // Also a guest: the ticket notice is the one they get.
      { product_id: 'single', holder_email: 'Guest@Example.com', holder_name: 'Gina', status: 'active', expires_at: END, created_at: PAST },
      { id: 'g1', product_id: 'free', holder_email: 'guest@example.com', holder_name: 'Gina', holder_profile_id: null, status: 'active', expires_at: END, created_at: PAST },
    ]
    await run()
    expect(cancelSession).toHaveBeenCalledWith(expect.objectContaining({ adminId: null }), 'e1')
    const to = sent.map((p) => p.to)
    expect(to).toContain('pass@example.com')
    expect(to).toContain('one@example.com')
    expect(to).not.toContain('old@example.com')
    expect(to).not.toContain('void@example.com')
    expect(to).not.toContain('tue@example.com')
    expect(to.filter((t) => t.toLowerCase() === 'guest@example.com')).toHaveLength(1)
    const kinds = Object.fromEntries(db.event_cancel_notices.map((n) => [n.recipient, n.kind]))
    expect(kinds['email:guest@example.com']).toBe('ticket')
  })

  it('a free place gets the attendee notice; a place given up before the cancel gets none', async () => {
    ticketed.mockResolvedValue(true)
    db.ticket_products = [{ id: 'free', kind: 'free_registration', event_id: 'e1', series_key: null, validity_days: null }]
    db.ticket_passes = [
      { id: 'p1', product_id: 'free', holder_email: 'kept@example.com', holder_name: 'Kim', holder_profile_id: null, status: 'active', expires_at: END, created_at: PAST },
      { id: 'p2', product_id: 'free', holder_email: 'left@example.com', holder_name: 'Lee', holder_profile_id: null, status: 'active', expires_at: END, created_at: PAST },
      // A role holder with a free place: the role notice says more.
      { id: 'p3', product_id: 'free', holder_email: 'rob@example.com', holder_name: 'Rob', holder_profile_id: 'r1', status: 'active', expires_at: END, created_at: PAST },
    ]
    db.ticket_admissions = [
      { event_id: 'e1', pass_id: 'p1', cancelled_at: null },
      { event_id: 'e1', pass_id: 'p2', cancelled_at: PAST },
      { event_id: 'e1', pass_id: 'p3', cancelled_at: null },
    ]
    await run()
    const to = sent.map((p) => p.to)
    expect(to).toContain('kept@example.com')
    expect(to).not.toContain('left@example.com')
    expect(to.filter((t) => t === 'rob@example.com')).toHaveLength(1)
    const kinds = Object.fromEntries(db.event_cancel_notices.map((n) => [n.recipient, n.kind]))
    expect(kinds['email:kept@example.com']).toBe('guest')
    expect(kinds['profile:r1']).toBe('role')
  })

  it('does not run cancelSession again when tickets were already cancelled', async () => {
    ticketed.mockResolvedValue(true)
    db.calendar_events = [event({ tickets_cancelled_at: PAST })]
    await run()
    expect(cancelSession).not.toHaveBeenCalled()
  })

  it('never finalises an event restored before it was due, or one still in its grace period', async () => {
    db.calendar_events = [
      event({ id: 'restored', cancelled_at: null, cancel_finalise_at: null }),
      event({ id: 'grace', cancel_finalise_at: FUTURE }),
    ]
    expect(await run()).toEqual({ finalised: 0, pending: 0, failed: [] })
    expect(sent).toEqual([])
    expect(db.calendar_events.every((e) => e.cancel_finalised_at === null)).toBe(true)
  })

  it('one event failing does not stop the next', async () => {
    db.calendar_events = [event({ id: 'bad' }), event()]
    ticketed.mockImplementation(async (_sb: unknown, e: unknown) => {
      if ((e as Row).id === 'bad') throw new Error('boom')
      return false
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await run()).toEqual({ finalised: 1, pending: 0, failed: ['bad'] })
  })

  it('logs the message of a Supabase error, which is a plain object, not "error"', async () => {
    db.calendar_events = [event({ id: 'bad' })]
    ticketed.mockImplementation(async () => { throw { message: 'permission denied for table x', code: '42501' } })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await run()).toEqual({ finalised: 0, pending: 0, failed: ['bad'] })
    expect(log).toHaveBeenCalledWith('[event-cancellations]', 'bad', 'permission denied for table x')
  })
})

describe('cancelAudience', () => {
  it('says delete when cancel_event would delete', async () => {
    attachments = { guests: 0, role_holders: 0, ticket_rows: 0 }
    expect(await cancelAudience(supabase, 'e1')).toEqual({ outcome: 'delete', guests: 0, roleHolders: 0, ticketHolders: 0 })
  })

  it('counts the people the job will tell, one each', async () => {
    attachments = { guests: 2, role_holders: 1, ticket_rows: 0 }
    expect(await cancelAudience(supabase, 'e1')).toEqual({ outcome: 'cancel', guests: 2, roleHolders: 1, ticketHolders: 0 })
  })

  it('is null for an unknown event', async () => {
    expect(await cancelAudience(supabase, 'nope')).toBeNull()
  })
})
