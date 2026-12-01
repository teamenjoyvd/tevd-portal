import { beforeEach, describe, expect, it, vi } from 'vitest'

// Unit coverage for the event-change/cancel guest notifier (issue 2607-DEV-592):
//  - diffEventFields: pure diff of the tracked fields.
//  - notifyGuestsOfEventUpdate: no-op on an empty diff; respects consumeEmailCap
//    per recipient; sends to all active (non-cancelled, non-expired) registrants.

// -- Seams --------------------------------------------------------------------

const mockCreateServiceClient = vi.fn()
const mockConsumeEmailCap = vi.fn()
const sentEmails: { to: string; template: string }[] = []

vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => mockCreateServiceClient(),
}))
vi.mock('@/lib/rate-limit', () => ({
  consumeEmailCap: (...args: unknown[]) => mockConsumeEmailCap(...args),
}))
vi.mock('@/lib/email/send', () => ({
  sendTransactionalEmail: vi.fn((opts: { to: string; template: string }) => {
    sentEmails.push({ to: opts.to, template: opts.template })
    return Promise.resolve({ sent: true })
  }),
}))
vi.mock('@/lib/email/templates/render', () => ({
  renderEmailTemplate: () => Promise.resolve('<html></html>'),
}))
vi.mock('@/lib/email/templates/GuestEventUpdatedEmail', () => ({
  GuestEventUpdatedEmail: () => null,
}))

beforeEach(() => {
  vi.clearAllMocks()
  sentEmails.length = 0
  mockConsumeEmailCap.mockResolvedValue(true)
})

// -- diffEventFields ------------------------------------------------------------

describe('diffEventFields', () => {
  it('returns an empty array when nothing tracked changed', async () => {
    const { diffEventFields } = await import('@/lib/notifications/guest-event-changes')
    const row = { start_time: '2026-08-01T10:00:00Z', end_time: '2026-08-01T12:00:00Z', meeting_url: 'https://meet.example/x' }
    expect(diffEventFields(row, { ...row })).toEqual([])
  })

  it('reports a changed field with formatted old/new values', async () => {
    const { diffEventFields } = await import('@/lib/notifications/guest-event-changes')
    const prev = { start_time: '2026-08-01T10:00:00Z', end_time: '2026-08-01T12:00:00Z', meeting_url: 'https://meet.example/old' }
    const next = { ...prev, meeting_url: 'https://meet.example/new' }
    const diff = diffEventFields(prev, next)
    expect(diff).toEqual([{ field: 'meeting_url', oldValue: 'https://meet.example/old', newValue: 'https://meet.example/new' }])
  })

  it('reports multiple changed fields', async () => {
    const { diffEventFields } = await import('@/lib/notifications/guest-event-changes')
    const prev = { start_time: '2026-08-01T10:00:00Z', end_time: '2026-08-01T12:00:00Z', meeting_url: null }
    const next = { start_time: '2026-08-02T10:00:00Z', end_time: '2026-08-02T12:00:00Z', meeting_url: null }
    const diff = diffEventFields(prev, next)
    expect(diff.map(d => d.field).sort()).toEqual(['end_time', 'start_time'])
  })

  it('treats null and empty-string meeting_url as unchanged', async () => {
    const { diffEventFields } = await import('@/lib/notifications/guest-event-changes')
    const prev = { start_time: '2026-08-01T10:00:00Z', end_time: '2026-08-01T12:00:00Z', meeting_url: null }
    const next = { ...prev, meeting_url: '' }
    expect(diffEventFields(prev, next)).toEqual([])
  })
})

// -- notifyGuestsOfEventUpdate --------------------------------------------------

type Place = { event_id?: string; attendee_email: string | null; attendee_name: string; ticket_passes: { holder_email: string; holder_profile_id: string | null } }
const guest = (email: string, name: string, eventId?: string): Place =>
  ({ event_id: eventId, attendee_email: email, attendee_name: name, ticket_passes: { holder_email: email, holder_profile_id: null } })
const member = (email: string, name: string, eventId?: string): Place =>
  ({ event_id: eventId, attendee_email: email, attendee_name: name, ticket_passes: { holder_email: email, holder_profile_id: 'm1' } })

// 2612-DEV-934: every registration is a ticket admission; guest_registrations
// is frozen and never read, so the fake refuses it.
function buildClient(opts: { title?: string; places?: Place[] }) {
  const event = { title: opts.title ?? 'Trip Kickoff' }
  // Rows without an event_id belong to event-1, the event the notifier is called for.
  const places = (opts.places ?? [guest('jane@example.com', 'Jane Guest')]).map(p => ({ ...p, event_id: p.event_id ?? 'event-1' }))
  return {
    from: (table: string) => {
      if (table === 'calendar_events') {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: event, error: null }) }) }) }
      }
      if (table === 'ticket_admissions') {
        return {
          select: () => ({
            in: (_col: string, ids: string[]) => ({
              is: () => ({ neq: () => Promise.resolve({ data: places.filter(p => ids.includes(p.event_id)), error: null }) }),
            }),
          }),
        }
      }
      throw new Error(`unexpected table ${table}`)
    },
  }
}

describe('listEventRecipients (2612-DEV-928)', () => {
  it('lists each event\'s mailed guests, so the admin count matches the email', async () => {
    const { listEventRecipients } = await import('@/lib/notifications/guest-event-changes')
    const client = buildClient({
      places: [
        guest('a@example.com', 'A', 'e1'),
        guest('A@example.com', 'A again', 'e1'),
        { event_id: 'e1', attendee_email: null, attendee_name: 'Pat', ticket_passes: { holder_email: 'pat@example.com', holder_profile_id: null } },
        guest('a@example.com', 'A', 'e2'),
        member('mem@example.com', 'Mem', 'e2'),
      ],
    })
    const byEvent = await listEventRecipients(client as never, ['e1', 'e2', 'e3'])
    expect(byEvent.get('e1')?.map(r => r.email)).toEqual(['a@example.com', 'pat@example.com'])
    expect(byEvent.get('e2')?.map(r => r.email)).toEqual(['a@example.com'])
    expect(byEvent.has('e3')).toBe(false)
  })

  it('asks for nothing when there are no events', async () => {
    const { listEventRecipients } = await import('@/lib/notifications/guest-event-changes')
    const from = vi.fn()
    expect((await listEventRecipients({ from } as never, [])).size).toBe(0)
    expect(from).not.toHaveBeenCalled()
  })
})

describe('notifyGuestsOfEventUpdate', () => {
  it('does not touch the DB when the diff is empty', async () => {
    const { notifyGuestsOfEventUpdate } = await import('@/lib/notifications/guest-event-changes')
    notifyGuestsOfEventUpdate('event-1', [])
    await new Promise(r => setTimeout(r, 0))
    expect(mockCreateServiceClient).not.toHaveBeenCalled()
  })

  it('sends to all active registrants under the daily cap', async () => {
    mockCreateServiceClient.mockReturnValue(buildClient({
      places: [guest('a@example.com', 'A'), guest('b@example.com', 'B')],
    }))
    const { notifyGuestsOfEventUpdate } = await import('@/lib/notifications/guest-event-changes')

    notifyGuestsOfEventUpdate('event-1', [{ field: 'start_time', oldValue: 'old', newValue: 'new' }])
    await new Promise(r => setTimeout(r, 10))

    expect(sentEmails.map(e => e.to).sort()).toEqual(['a@example.com', 'b@example.com'])
    expect(sentEmails.every(e => e.template === 'guest_event_updated')).toBe(true)
  })

  it('sends once per address, to guests only, never to members (2611-DEV-907, 2612-DEV-934)', async () => {
    mockCreateServiceClient.mockReturnValue(buildClient({
      places: [
        { attendee_email: null, attendee_name: 'Pat', ticket_passes: { holder_email: 'pat@example.com', holder_profile_id: null } },
        guest('Both@example.com', 'Both'),
        guest('both@example.com', 'Both again'),
        member('mem@example.com', 'Mem'),
      ],
    }))
    const { notifyGuestsOfEventUpdate } = await import('@/lib/notifications/guest-event-changes')

    notifyGuestsOfEventUpdate('event-1', [{ field: 'start_time', oldValue: 'old', newValue: 'new' }])
    await vi.waitFor(() => expect(sentEmails).toHaveLength(2))

    expect(sentEmails.map(e => e.to).sort()).toEqual(['Both@example.com', 'pat@example.com'])
  })

  it('skips a recipient over the daily email cap', async () => {
    mockCreateServiceClient.mockReturnValue(buildClient({ places: [guest('capped@example.com', 'Capped')] }))
    mockConsumeEmailCap.mockResolvedValue(false)
    const { notifyGuestsOfEventUpdate } = await import('@/lib/notifications/guest-event-changes')

    notifyGuestsOfEventUpdate('event-1', [{ field: 'start_time', oldValue: 'old', newValue: 'new' }])
    await new Promise(r => setTimeout(r, 10))

    expect(sentEmails).toHaveLength(0)
  })
})
