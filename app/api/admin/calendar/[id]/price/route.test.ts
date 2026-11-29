import { beforeEach, describe, expect, it, vi } from 'vitest'

// 2611-DEV-860: the guard, the body and the mapping of outcomes. What the
// change does is tested in lib/server/tickets/price.test.ts.
const mockAuth = vi.fn()
const mockGet = vi.fn()
const mockSet = vi.fn()
let role = 'admin'

vi.mock('@clerk/nextjs/server', () => ({ auth: () => mockAuth() }))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { id: 'admin-profile', role } }) }) }) }),
  }),
}))
vi.mock('@/lib/server/tickets/price', () => ({
  MAX_PRICE_CENTS: 100_000,
  getEventPrice: (...args: unknown[]) => mockGet(...args),
  setEventPrice: (...args: unknown[]) => mockSet(...args),
}))

const { GET, PATCH } = await import('./route')
const ID = '0b5c3a52-5a8e-4f3e-9a51-1f2d3c4b5a69'
const params = (id = ID) => ({ params: Promise.resolve({ id }) })
const patch = (body: unknown, id = ID) =>
  PATCH(new Request('http://localhost/api', { method: 'PATCH', body: JSON.stringify(body) }), params(id))
const PRICE = { editable: true, reason: null, state: { kind: 'paid', price_cents: 700 }, series_price_cents: null }

beforeEach(() => {
  role = 'admin'
  mockAuth.mockReset().mockResolvedValue({ userId: 'u1' })
  mockGet.mockReset().mockResolvedValue(PRICE)
  mockSet.mockReset().mockResolvedValue({ ok: true, price: PRICE })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('/api/admin/calendar/[id]/price', () => {
  it('refuses a signed-out caller', async () => {
    mockAuth.mockResolvedValue({ userId: null })
    expect((await GET(new Request('http://localhost'), params())).status).toBe(401)
    expect((await patch({ kind: 'free' })).status).toBe(401)
  })

  it.each(['core', 'member', 'guest'])('refuses %s', async (r) => {
    role = r
    expect((await GET(new Request('http://localhost'), params())).status).toBe(403)
    expect((await patch({ kind: 'free' })).status).toBe(403)
    expect(mockSet).not.toHaveBeenCalled()
  })

  it('reads the price, and 404s an id that is not an event', async () => {
    expect(await (await GET(new Request('http://localhost'), params())).json()).toEqual(PRICE)
    expect((await GET(new Request('http://localhost'), params('not-a-uuid'))).status).toBe(404)
    mockGet.mockResolvedValue(null)
    expect((await GET(new Request('http://localhost'), params())).status).toBe(404)
  })

  it.each([
    ['zero', { kind: 'paid', price_cents: 0 }],
    ['a fraction of a cent', { kind: 'paid', price_cents: 1.5 }],
    ['too much', { kind: 'paid', price_cents: 100_001 }],
    ['another kind', { kind: 'pack' }],
    ['no body', null],
  ])('rejects %s', async (_label, body) => {
    expect((await patch(body)).status).toBe(400)
    expect(mockSet).not.toHaveBeenCalled()
  })

  it('sets a price or free as the calling admin', async () => {
    expect((await patch({ kind: 'paid', price_cents: 700 })).status).toBe(200)
    expect(mockSet).toHaveBeenLastCalledWith(expect.anything(), ID, { kind: 'paid', price_cents: 700 }, 'admin-profile')
    expect((await patch({ kind: 'free' })).status).toBe(200)
    expect(mockSet).toHaveBeenLastCalledWith(expect.anything(), ID, { kind: 'free' }, 'admin-profile')
  })

  it.each(['series', 'ended', 'not_ticketed'])('answers 409 when the event is %s', async (code) => {
    mockSet.mockResolvedValue({ ok: false, code })
    const res = await patch({ kind: 'free' })
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code })
  })
})
