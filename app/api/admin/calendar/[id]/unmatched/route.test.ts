import { beforeEach, describe, expect, it, vi } from 'vitest'

// 2612-DEV-936: the hub's unmatched Zoom participants. What a decision does is
// tested in SQL (supabase/tests/unmatched.sql); here: who may call, the body,
// that the row belongs to the event, and how outcomes map to statuses.

const h = vi.hoisted(() => ({
  userId: 'user_1' as string | null,
  role: 'admin',
  rows: [] as Record<string, unknown>[],
  rpc: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: h.userId }) }))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    rpc: h.rpc,
    from: (table: string) => {
      const filters: [string, unknown][] = []
      const run = () => {
        if (table === 'profiles') return [{ id: 'prof_admin', role: h.role }]
        return h.rows.filter((r) => filters.every(([k, v]) => r[k] === v))
      }
      const q: Record<string, unknown> = {
        select: () => q,
        order: () => q,
        eq: (k: string, v: unknown) => (filters.push([k, v]), q),
        single: async () => ({ data: run()[0] ?? null, error: null }),
        maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
        then: (ok: (v: unknown) => void) => ok({ data: run(), error: null }),
      }
      return q
    },
  }),
}))

import { GET } from './route'
import { POST } from './[rowId]/route'

const EV = '11111111-1111-4111-8111-111111111111'
const ADM = '22222222-2222-4222-8222-222222222222'
const get = () => GET(new Request('http://x'), { params: Promise.resolve({ id: EV }) })
const post = (body: unknown, rowId = 'u1', id = EV) =>
  POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ id, rowId }) })

beforeEach(() => {
  h.userId = 'user_1'
  h.role = 'admin'
  h.rpc.mockReset()
  h.rows = [
    { id: 'u2', event_id: EV, name: 'Host', email: null, minutes: 60, status: 'ignored', admission_id: null },
    { id: 'u1', event_id: EV, name: 'Ann at work', email: 'work@example.com', minutes: 15, status: 'new', admission_id: null },
  ]
})

describe('unmatched participants routes', () => {
  it.each([
    ['list', () => get()],
    ['decide', () => post({ action: 'ignore' })],
  ])('%s: admins only', async (_n, call) => {
    for (const role of ['core', 'member', 'guest']) {
      h.role = role
      expect((await call()).status).toBe(403)
    }
    h.userId = null
    expect((await call()).status).toBe(401)
    expect(h.rpc).not.toHaveBeenCalled()
  })

  it('lists the event\'s rows, open ones first', async () => {
    const body = await (await get()).json()
    expect(body.rows.map((r: { id: string }) => r.id)).toEqual(['u1', 'u2'])
  })

  it('attaches to a place, as the calling admin', async () => {
    h.rpc.mockResolvedValue({ data: 'attached', error: null })
    const res = await post({ action: 'attach', admissionId: ADM })
    expect(await res.json()).toEqual({ outcome: 'attached' })
    expect(h.rpc).toHaveBeenCalledWith('resolve_unmatched_participant', { p_id: 'u1', p_action: 'attach', p_admission_id: ADM, p_actor: 'prof_admin' })
  })

  it('walk-in and ignore pass no admission', async () => {
    h.rpc.mockResolvedValue({ data: 'walk_in', error: null })
    await post({ action: 'walk_in' })
    expect(h.rpc.mock.calls[0][1]).toMatchObject({ p_action: 'walk_in', p_admission_id: null })
  })

  it.each([
    [{ action: 'attach' }],
    [{ action: 'attach', admissionId: 'not-a-uuid' }],
    [{ action: 'merge' }],
    [null],
  ])('refuses a bad body %j', async (body) => {
    expect((await post(body)).status).toBe(400)
    expect(h.rpc).not.toHaveBeenCalled()
  })

  it('refuses a row of another event', async () => {
    expect((await post({ action: 'ignore' }, 'u1', '33333333-3333-4333-8333-333333333333')).status).toBe(404)
    expect(h.rpc).not.toHaveBeenCalled()
  })

  it.each([
    ['already_resolved', 409],
    ['wrong_event', 409],
    ['not_found', 404],
  ])('maps %s to %i', async (outcome, status) => {
    h.rpc.mockResolvedValue({ data: outcome, error: null })
    expect((await post({ action: 'attach', admissionId: ADM })).status).toBe(status)
  })
})
