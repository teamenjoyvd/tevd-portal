/**
 * 2611-DEV-824: a member cannot create a share link for a cancelled event.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const EVENT_ID = '11111111-1111-4111-8111-111111111111'

let event: Record<string, unknown> | null
let shareWrites: string[]

const supabase = {
  from: (table: string) => {
    const chain: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'is', 'order']) chain[m] = () => chain
    chain.single = async () => (table === 'calendar_events' ? { data: event, error: null } : { data: null, error: null })
    chain.maybeSingle = async () => ({ data: null, error: null })
    chain.insert = () => { shareWrites.push(table); return chain }
    chain.update = () => { shareWrites.push(table); return chain }
    return chain
  },
}

vi.mock('@/lib/supabase/with-profile', () => ({
  requireAuth: async () => ({ userId: 'clerk_member' }),
  withProfile: async () => ({ userId: 'clerk_member', supabase, profile: { id: 'p1', role: 'member' }, error: null }),
}))
vi.mock('@/lib/utils/lang-cookie', () => ({ getLangFromCookies: async () => 'en' }))
vi.mock('@/lib/server/event-shares', () => ({ fetchEventShares: vi.fn() }))

const { POST } = await import('./route')
const post = () =>
  POST(new Request('http://x', {
    method: 'POST',
    body: JSON.stringify({ event_id: EVENT_ID, share_method: 'clipboard' }),
  }) as unknown as Parameters<typeof POST>[0])

beforeEach(() => {
  event = { id: EVENT_ID, allow_guest_registration: true, cancelled_at: null }
  shareWrites = []
})

describe('POST /api/profile/event-shares', () => {
  it('refuses a cancelled event with event_cancelled and writes no link', async () => {
    event = { ...event, cancelled_at: new Date(Date.now() - 60_000).toISOString() }
    const res = await post()
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('event_cancelled')
    expect(shareWrites).toEqual([])
  })

  it('still refuses an event without guest registration first', async () => {
    event = { ...event, allow_guest_registration: false }
    expect((await post()).status).toBe(400)
  })
})
