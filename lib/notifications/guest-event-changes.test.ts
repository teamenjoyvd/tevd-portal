import { beforeEach, describe, expect, it, vi } from 'vitest'

// Unit coverage for the event-change/cancel guest notifier (issue 2607-DEV-592):
//  - diffEventFields: pure diff of the tracked fields.
//  - notifyGuestsOfEventUpdate: no-op on an empty diff; respects consumeEmailCap
//    per recipient; sends to all active (non-cancelled, non-expired) registrants.

// -- Seams --------------------------------------------------------------------

const mockCreateServiceClient = vi.fn()
const mockConsumeEmailCap = vi.fn()
const sentEmails: { to: string; template: string; subject: string; html: string }[] = []

vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => mockCreateServiceClient(),
}))
vi.mock('@/lib/rate-limit', () => ({
  consumeEmailCap: (...args: unknown[]) => mockConsumeEmailCap(...args),
}))
vi.mock('@/lib/email/send', () => ({
  sendTransactionalEmail: vi.fn((opts: { to: string; template: string; subject: string; html: string }) => {
    sentEmails.push({ to: opts.to, template: opts.template, subject: opts.subject, html: opts.html })
    return Promise.resolve({ sent: true })
  }),
}))
vi.mock('@/lib/utils/base-url', () => ({ getBaseUrl: async () => 'https://portal.example' }))

beforeEach(() => {
  vi.clearAllMocks()
  sentEmails.length = 0
  mockConsumeEmailCap.mockResolvedValue(true)
})

// -- diffEventFields ------------------------------------------------------------

describe('diffEventFields', () => {
  const row = { start_time: '2026-08-01T10:00:00Z', end_time: '2026-08-01T12:00:00Z', meeting_url: 'https://meet.example/x' }
  const diff = async (prev: object, next: object) =>
    (await import('@/lib/notifications/guest-event-changes')).diffEventFields({ ...row, ...prev }, { ...row, ...next })

  it('is null when nothing tracked changed, however the time is written', async () => {
    expect(await diff({}, {})).toBeNull()
    expect(await diff({}, { start_time: '2026-08-01T10:00:00+00:00' })).toBeNull()
    expect(await diff({ meeting_url: null }, { meeting_url: '' })).toBeNull()
  })
  it('keeps the old start, the new end and that the link is new, never the link', async () => {
    expect(await diff({}, { start_time: '2026-08-02T10:00:00Z' })).toEqual({ wasStart: row.start_time, newEnd: null, newLink: false })
    expect(await diff({}, { end_time: '2026-08-01T13:00:00Z' })).toEqual({ wasStart: null, newEnd: '2026-08-01T13:00:00Z', newLink: false })
    expect(await diff({}, { meeting_url: 'https://meet.example/new' })).toEqual({ wasStart: null, newEnd: null, newLink: true })
  })
  it('a link that was only removed is nothing to tell people', async () => {
    expect(await diff({}, { meeting_url: null })).toBeNull()
  })
})

// -- notifyGuestsOfEventUpdate --------------------------------------------------

type Place = { id?: string; mode?: string; event_id?: string; attendee_email: string | null; attendee_name: string; ticket_passes: { holder_email: string; holder_profile_id: string | null } }
const guest = (email: string, name: string, eventId?: string): Place =>
  ({ event_id: eventId, attendee_email: email, attendee_name: name, ticket_passes: { holder_email: email, holder_profile_id: null } })
const member = (email: string, name: string, eventId?: string): Place =>
  ({ event_id: eventId, attendee_email: email, attendee_name: name, ticket_passes: { holder_email: email, holder_profile_id: 'm1' } })

// 2612-DEV-934: every registration is a ticket admission; guest_registrations
// is frozen and never read, so the fake refuses it.
function buildClient(opts: { places?: Place[]; languages?: { email: string; lang: string }[] }) {
  const event = {
    id: 'event-1', title: 'Trip Kickoff', start_time: '2026-08-01T16:00:00Z', source: 'portal', zoom_event_ref: null,
    meeting_url: 'https://meet.example/secret', location: 'ул. Примерна 1', in_person_capacity: null,
  }
  // Rows without an event_id belong to event-1, the event the notifier is called for.
  const places = (opts.places ?? [guest('jane@example.com', 'Jane Guest')]).map((p, i) => ({ id: `a${i + 1}`, mode: 'online', ...p, event_id: p.event_id ?? 'event-1' }))
  return {
    from: (table: string) => {
      if (table === 'calendar_events') {
        return { select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: event, error: null }) }) }) }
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
      if (table === 'email_languages') return { select: () => ({ in: async () => ({ data: opts.languages ?? [], error: null }) }) }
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

const newStart = { wasStart: '2026-08-01T10:00:00Z', newEnd: null, newLink: false }

describe('notifyGuestsOfEventUpdate', () => {
  it('does not touch the DB when the diff is empty', async () => {
    const { notifyGuestsOfEventUpdate } = await import('@/lib/notifications/guest-event-changes')
    notifyGuestsOfEventUpdate('event-1', null)
    await new Promise(r => setTimeout(r, 0))
    expect(mockCreateServiceClient).not.toHaveBeenCalled()
  })

  it('sends to all active registrants under the daily cap', async () => {
    mockCreateServiceClient.mockReturnValue(buildClient({
      places: [guest('a@example.com', 'A'), guest('b@example.com', 'B')],
    }))
    const { notifyGuestsOfEventUpdate } = await import('@/lib/notifications/guest-event-changes')

    notifyGuestsOfEventUpdate('event-1', newStart)
    await vi.waitFor(() => expect(sentEmails).toHaveLength(2))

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

    notifyGuestsOfEventUpdate('event-1', newStart)
    await vi.waitFor(() => expect(sentEmails).toHaveLength(2))

    expect(sentEmails.map(e => e.to).sort()).toEqual(['Both@example.com', 'pat@example.com'])
  })

  it('skips a recipient over the daily email cap', async () => {
    mockCreateServiceClient.mockReturnValue(buildClient({ places: [guest('capped@example.com', 'Capped')] }))
    mockConsumeEmailCap.mockResolvedValue(false)
    const { notifyGuestsOfEventUpdate } = await import('@/lib/notifications/guest-event-changes')

    notifyGuestsOfEventUpdate('event-1', newStart)
    await new Promise(r => setTimeout(r, 10))

    expect(sentEmails).toHaveLength(0)
  })

  it('writes to each person in their language, with the old time and their own page (2612-DEV-1063)', async () => {
    mockCreateServiceClient.mockReturnValue(buildClient({
      places: [guest('a@example.com', 'A'), guest('b@example.com', 'B')],
      languages: [{ email: 'b@example.com', lang: 'en' }],
    }))
    const { notifyGuestsOfEventUpdate } = await import('@/lib/notifications/guest-event-changes')
    notifyGuestsOfEventUpdate('event-1', newStart)
    await vi.waitFor(() => expect(sentEmails).toHaveLength(2))

    const [bg, en] = sentEmails
    expect([bg.subject, en.subject]).toEqual(['Нов начален час, 19:00: Trip Kickoff', 'New start time, 19:00: Trip Kickoff'])
    expect(bg.html).toContain('13:00</s>')
    expect(en.html).toContain('https://portal.example/events/event-1/join?a=a2')
    for (const { html } of sentEmails) expect(html).not.toContain('meet.example')
  })

  it('a new link goes only to those joining online', async () => {
    mockCreateServiceClient.mockReturnValue(buildClient({
      places: [{ ...guest('room@example.com', 'R'), mode: 'in_person' }, guest('online@example.com', 'O')],
    }))
    const { notifyGuestsOfEventUpdate } = await import('@/lib/notifications/guest-event-changes')
    notifyGuestsOfEventUpdate('event-1', { wasStart: null, newEnd: null, newLink: true })
    await vi.waitFor(() => expect(sentEmails).toHaveLength(1))
    await new Promise(r => setTimeout(r, 20))
    expect(sentEmails.map(e => e.to)).toEqual(['online@example.com'])
    expect(sentEmails[0].html).not.toContain('meet.example')
  })
})
