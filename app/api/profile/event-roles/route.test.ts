/**
 * 2611-DEV-825: the profile's role list leaves out cancelled events. The
 * embed must be an inner join, or the filter would only blank the event and
 * keep the role row.
 */
import { describe, expect, it, vi } from 'vitest'

const calls: Array<[string, unknown[]]> = []
const supabase = {
  from: (table: string) => {
    calls.push(['from', [table]])
    const chain: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'is']) chain[m] = (...a: unknown[]) => { calls.push([m, a]); return chain }
    chain.order = async () => ({ data: [], error: null })
    return chain
  },
}

vi.mock('@/lib/supabase/with-profile', () => ({
  withProfile: async () => ({ userId: 'clerk_member', supabase, profile: { id: 'p1' }, error: null }),
}))

const { GET } = await import('./route')

describe('GET /api/profile/event-roles', () => {
  it('inner-joins the event and drops cancelled ones', async () => {
    const res = await GET()
    expect(res.status).toBe(200)
    const select = calls.find(([m]) => m === 'select')?.[1][0] as string
    expect(select).toContain('calendar_events!inner(')
    expect(calls).toContainEqual(['is', ['calendar_events.cancelled_at', null]])
    expect(calls).toContainEqual(['eq', ['profile_id', 'p1']])
  })
})
