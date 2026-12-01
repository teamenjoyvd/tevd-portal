import { beforeEach, describe, expect, it, vi } from 'vitest'

// 2612-DEV-940: /api/admin/stats. The numbers are tested in SQL
// (supabase/tests/stats.sql) and the grouping in lib/stats.test.ts; here: who
// may call, the window, and the CSV views.

const h = vi.hoisted(() => ({ userId: 'user_1' as string | null, role: 'admin', rpc: vi.fn() }))

vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: h.userId }) }))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    rpc: h.rpc,
    from: () => {
      const q: Record<string, unknown> = {
        select: () => q,
        eq: () => q,
        single: async () => ({ data: { id: 'prof_admin', role: h.role }, error: null }),
        maybeSingle: async () => ({ data: { id: 'prof_admin', role: h.role }, error: null }),
      }
      return q
    },
  }),
}))

import { GET } from './route'

const get = (qs = '') => GET(new Request(`http://x/api/admin/stats${qs}`))
const ev = (over: Record<string, unknown>) => ({
  event_id: 'e1', title: '=cmd', start_time: '2026-11-03T17:00:00Z', series_key: 'tuesday', week_start: '2026-11-02',
  cancelled: false, registered: 10, online: 6, in_person: 4, in_meeting: 7, participated: 5, no_show: 3,
  waitlisted: 0, dropped: 1, revenue_cents: 5000, link_visitors: 20, ...over,
})

beforeEach(() => {
  h.userId = 'user_1'
  h.role = 'admin'
  h.rpc.mockReset()
  h.rpc.mockImplementation(async (fn: string) => {
    if (fn === 'attendance_stats') return { data: [ev({}), ev({ event_id: 'e2', start_time: '2026-11-05T17:00:00Z', registered: 2, no_show: null, revenue_cents: 1000 })], error: null }
    if (fn === 'sharer_stats') return { data: [{ profile_id: 'p1', name: 'Sam Sharer', links: 2, visitors: 8, registered: 4, in_meeting: 3, participated: 2 }], error: null }
    return { data: 3000, error: null }
  })
})

describe('/api/admin/stats', () => {
  it('admins only', async () => {
    for (const role of ['core', 'member', 'guest']) {
      h.role = role
      expect((await get()).status).toBe(403)
    }
    h.userId = null
    expect((await get()).status).toBe(401)
    expect(h.rpc).not.toHaveBeenCalled()
  })

  it('refuses a bad window or view', async () => {
    expect((await get('?from=yesterday')).status).toBe(400)
    expect((await get('?from=2026-11-10&to=2026-11-01')).status).toBe(400)
    expect((await get('?view=secrets')).status).toBe(400)
  })

  it('asks for Sofia days, the last one included', async () => {
    const body = await (await get('?from=2026-11-01&to=2026-11-30')).json()
    // Sofia is UTC+2 in November.
    expect(h.rpc).toHaveBeenCalledWith('attendance_stats', { p_from: '2026-10-31T22:00:00.000Z', p_to: '2026-11-30T22:00:00.000Z' })
    expect(body.events).toHaveLength(2)
    expect(body.prepaid_cents).toBe(3000)
  })

  it('CSV per series sums the events, with the no-show rate over finished events', async () => {
    const res = await get('?from=2026-11-01&to=2026-11-30&view=series&format=csv')
    expect(res.headers.get('Content-Disposition')).toBe('attachment; filename="stats-series-2026-11-01-2026-11-30.csv"')
    const [header, line] = (await res.text()).replace(/^﻿/, '').trimEnd().split('\r\n')
    expect(header.startsWith('"Series";"Date";"Events"')).toBe(true)
    expect(line).toMatch(/^"tuesday";"03\.11\.2026";2;12;12;8;14;10;3;"30%";40;"60,00\s€"$/)
  })

  it('CSV per event guards a title that looks like a formula', async () => {
    const [, line] = (await (await get('?view=event&format=csv')).text()).replace(/^﻿/, '').split('\r\n')
    expect(line.startsWith('"\'=cmd"')).toBe(true)
  })

  it('CSV leaderboard', async () => {
    const [, line] = (await (await get('?view=sharers&format=csv')).text()).replace(/^﻿/, '').split('\r\n')
    expect(line).toBe('"Sam Sharer";2;8;4;"50%";3;2;"50%"')
  })
})
