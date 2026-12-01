import { beforeEach, describe, expect, it, vi } from 'vitest'

// 2612-DEV-939: the hub's CSV export. Rows, stages and revenue are tested in
// SQL (supabase/tests/journey-revenue.sql); here: who may call, the sheets,
// the columns, and that guest-typed text cannot run as a formula.

const h = vi.hoisted(() => ({
  userId: 'user_1' as string | null,
  role: 'admin',
  tables: {} as Record<string, Record<string, unknown>[]>,
  rpc: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: h.userId }) }))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    rpc: h.rpc,
    from: (table: string) => {
      const filters: ((r: Record<string, unknown>) => boolean)[] = []
      const run = () => {
        if (table === 'profiles') return [{ id: 'prof_admin', role: h.role }]
        return (h.tables[table] ?? []).filter((r) => filters.every((f) => f(r)))
      }
      const q: Record<string, unknown> = {
        select: () => q,
        order: () => q,
        eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), q),
        in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), q),
        single: async () => ({ data: run()[0] ?? null, error: null }),
        maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
        then: (ok: (v: unknown) => void) => ok({ data: run(), error: null }),
      }
      return q
    },
  }),
}))

import { GET } from './route'

const EV = '11111111-1111-4111-8111-111111111111'
const get = (sheet?: string) =>
  GET(new Request(`http://x/api/admin/calendar/${EV}/export${sheet ? `?sheet=${sheet}` : ''}`), { params: Promise.resolve({ id: EV }) })
const lines = async (res: Response) => (await res.text()).replace(/^﻿/, '').trimEnd().split('\r\n')

const row = (over: Record<string, unknown>) => ({
  id: 'a1', name: 'Ann', email: 'ann@example.com', is_member: false, mode: 'online', admitted_via: 'registration',
  share_link_id: 'l1', sharer_name: 'Sam Sharer', product_kind: 'single', revenue_cents: 1000, order_id: 'o1',
  order_total_cents: 1000, refunded_cents: 0, refunded_at: null, registered_at: '2026-12-01T08:00:00Z',
  email_delivered_at: '2026-12-01T08:01:00Z', email_bounced_at: null, join_clicked_at: null, in_meeting_at: null,
  participated_minutes: null, participation_source: null, stage: 'email_received', exit: null, checked_in_at: null,
  cancelled_at: null, cancelled_by_name: null, ...over,
})

beforeEach(() => {
  h.userId = 'user_1'
  h.role = 'admin'
  h.rpc.mockReset()
  h.rpc.mockResolvedValue({
    data: [
      row({}),
      row({ id: 'a2', name: '=HYPERLINK("x")', stage: 'participated', participated_minutes: 40, participation_source: 'report' }),
      row({ id: 'a3', name: 'Walk Up', share_link_id: null, sharer_name: null, cancelled_at: '2026-12-01T09:00:00Z' }),
    ],
    error: null,
  })
  h.tables = {
    calendar_events: [{ id: EV, start_time: '2026-12-05T17:00:00Z' }],
    event_share_links: [{ id: 'l1', event_id: EV, created_at: '2026-11-30T10:00:00Z', revoked_at: null, profiles: { first_name: 'Sam', last_name: 'Sharer' } }],
    share_link_visits: [
      { link_id: 'l1', visit_day: '2026-11-30', visitor_hash: 'g1', profile_id: null, opens: 2, visitors: 1 },
      { link_id: 'l1', visit_day: '2026-11-30', visitor_hash: 'g2', profile_id: null, opens: 1, visitors: 1 },
      { link_id: 'l1', visit_day: '2026-12-01', visitor_hash: 'g1', profile_id: null, opens: 1, visitors: 1 },
      { link_id: 'l1', visit_day: '2026-12-01', visitor_hash: 'g3', profile_id: null, opens: 1, visitors: 1 },
    ],
    zoom_unmatched_participants: [{ event_id: EV, name: '+359 phone', email: null, minutes: 22, status: 'new', resolved_at: null }],
  }
})

describe('hub CSV export', () => {
  it('admins only', async () => {
    for (const role of ['core', 'member', 'guest']) {
      h.role = role
      expect((await get()).status).toBe(403)
    }
    h.userId = null
    expect((await get()).status).toBe(401)
    expect(h.rpc).not.toHaveBeenCalled()
  })

  it('refuses an unknown sheet and a missing event', async () => {
    expect((await get('secrets')).status).toBe(400)
    h.tables.calendar_events = []
    expect((await get()).status).toBe(404)
  })

  it('people: one row per person, with the stage columns, as a download', async () => {
    const res = await get()
    expect(res.headers.get('Content-Disposition')).toBe('attachment; filename="event-2026-12-05-people.csv"')
    expect(h.rpc).toHaveBeenCalledWith('hub_export_rows', { p_event_id: EV })
    const [header, ...body] = await lines(res)
    expect(header.split(';').length).toBe(26)
    expect(header).toContain('"Price earned"')
    expect(body).toHaveLength(3)
    expect(body[0]).toContain('"ann@example.com"')
    expect(body[1]).toContain('"\'=HYPERLINK(""x"")"')
    expect(body[1]).toContain(';40;"report";"yes";')
    expect(body[2]).toContain('"the attendee"')
  })

  it('sharers: each link\'s funnel from visitors to participated', async () => {
    const [header, line] = await lines(await get('sharers'))
    expect(header).toContain('"Registered / visitors"')
    // 4 visitors (g1 counts once a day, on two days; g2; g3); 2 registered via the link; 1 participated.
    expect(line).toBe('"Sam Sharer";"l1";"30.11.2026, 12:00";"no";5;4;2;"50%";1;1;"50%"')
  })

  it('unmatched: Zoom\'s names, guarded like any other text', async () => {
    const [, line] = await lines(await get('unmatched'))
    expect(line).toBe('"\'+359 phone";;22;"new";""')
  })
})
