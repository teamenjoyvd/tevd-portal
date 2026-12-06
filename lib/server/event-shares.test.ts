import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchEventShares } from './event-shares'
import type { JourneyRow } from '@/lib/journey'

// fetchEventShares reads people from event_journey (2611-DEV-896) and keeps
// the status and name filters in TypeScript. Member rows arrive with a NULL
// email, so the name search must not touch email (2608-DEV-705).

type RawLink = {
  id: string
  token: string
  share_method: string
  created_at: string
  revoked_at: string | null
  event: { id: string; title: string; start_time: string } | null
}

type Visit = { link_id: string; visit_day: string; visitor_hash: string; profile_id: string | null; opens: number }

function buildClient(links: RawLink[], journey: Record<string, JourneyRow[]>, calls: unknown[] = [], visits: Visit[] = []) {
  const builder = (data: unknown[]) => {
    const b = {
      select: () => b,
      eq: () => b,
      gte: () => b,
      lte: () => b,
      order: () => b,
      in: (_col: string, ids: string[]) => builder((data as Visit[]).filter((v) => ids.includes(v.link_id))),
      then: (resolve: (v: { data: unknown[]; error: null }) => unknown) => resolve({ data, error: null }),
    }
    return b
  }
  return {
    from: (table: string) => builder(table === 'share_link_visits' ? visits : links),
    rpc: async (fn: string, args: { p_event_id: string; p_viewer: string }) => {
      calls.push([fn, args])
      return { data: journey[args.p_event_id] ?? [], error: null }
    },
  } as unknown as SupabaseClient
}

function row(over: Partial<JourneyRow> & { id: string; name: string }): JourneyRow {
  return {
    source: 'admission', pass_id: null, email: 'guest@example.com', profile_id: null, is_member: false,
    mode: 'online', admitted_via: 'registration', share_link_id: 'l1', sharer_profile_id: 'p1', sharer_name: 'Me',
    registered_at: '2026-08-01T10:00:00.000Z', email_sent_at: null, email_delivered_at: null, email_bounced_at: null,
    join_clicked_at: null, in_meeting_at: null, left_at: null, participated_minutes: null, participation_source: null, cancelled_at: null, join_interest_at: null,
    stage: 'registered', exit: null,
    ...over,
  }
}

const link = (id = 'l1', eventId = 'e1'): RawLink => ({
  id, token: `tok-${id}`, share_method: 'native', created_at: '2026-08-01T09:00:00.000Z', revoked_at: null,
  event: { id: eventId, title: 'Kickoff', start_time: '2026-09-01T18:00:00.000Z' },
})

const memberRow = row({ id: 'm1', name: 'Ivan Petrov', email: null, profile_id: 'pm', is_member: true, source: 'registration' })
const guestRow = row({ id: 'g1', name: 'Външен Гост', email: 'ext@example.com', stage: 'in_meeting', in_meeting_at: '2026-09-01T18:05:00.000Z' })

async function run(links: RawLink[], journey: Record<string, JourneyRow[]>, filters = {}) {
  const { data, error } = await fetchEventShares(buildClient(links, journey), 'p1', filters)
  expect(error).toBeNull()
  return data!
}

describe('fetchEventShares', () => {
  it('counts opens, and visitors once a day for guests and once per profile for members', async () => {
    const visits: Visit[] = [
      { link_id: 'l1', visit_day: '2026-09-01', visitor_hash: 'a', profile_id: null, opens: 3 },
      { link_id: 'l1', visit_day: '2026-09-02', visitor_hash: 'a', profile_id: null, opens: 1 },
      { link_id: 'l1', visit_day: '2026-09-01', visitor_hash: 'profile:pm', profile_id: 'pm', opens: 1 },
      { link_id: 'l1', visit_day: '2026-09-02', visitor_hash: 'profile:pm', profile_id: 'pm', opens: 2 },
      { link_id: 'l9', visit_day: '2026-09-01', visitor_hash: 'z', profile_id: null, opens: 5 },
    ]
    const { data } = await fetchEventShares(buildClient([link('l1'), link('l2')], {}, [], visits), 'p1', {})
    expect(data!.map((l) => [l.id, l.opens, l.visitors])).toEqual([['l1', 7, 3], ['l2', 0, 0]])
  })

  it('asks event_journey once per event, as the member', async () => {
    const calls: unknown[] = []
    await fetchEventShares(buildClient([link('l1', 'e1'), link('l2', 'e1'), link('l3', 'e2')], {}, calls), 'p1', {})
    expect(calls).toEqual([
      ['event_journey', { p_event_id: 'e1', p_viewer: 'p1' }],
      ['event_journey', { p_event_id: 'e2', p_viewer: 'p1' }],
    ])
  })

  it('puts each person under the link that brought them, and drops the rest', async () => {
    const other = row({ id: 'o1', name: 'Other', share_link_id: 'l2' })
    const own = row({ id: 'self', name: 'Me', share_link_id: null })
    const data = await run([link('l1'), link('l2')], { e1: [memberRow, guestRow, other, own] })
    expect(data.find((l) => l.id === 'l1')!.guests.map((g) => g.id)).toEqual(['m1', 'g1'])
    expect(data.find((l) => l.id === 'l2')!.guests.map((g) => g.id)).toEqual(['o1'])
  })

  it('maps the stage to a status and the meeting time to attended_at', async () => {
    const [l] = await run([link()], { e1: [guestRow] })
    expect(l.guests[0]).toMatchObject({ status: 'attended', stage: 'in_meeting', attended_at: '2026-09-01T18:05:00.000Z' })
  })

  it('filters by status', async () => {
    const revoked = row({ id: 'r1', name: 'Revoked', exit: 'revoked' })
    const data = await run([link()], { e1: [memberRow, guestRow, revoked] }, { status: 'cancelled' })
    expect(data[0].guests.map((g) => g.id)).toEqual(['r1'])
  })

  it('matches a member row by name although its email is null', async () => {
    expect((await run([link()], { e1: [memberRow, guestRow] }, { q: 'ivan' }))[0].guests.map((g) => g.id)).toEqual(['m1'])
    expect((await run([link()], { e1: [memberRow, guestRow] }, { q: 'nobody' }))[0].guests).toHaveLength(0)
  })
})
