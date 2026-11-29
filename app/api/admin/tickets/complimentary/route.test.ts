import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockAuth = vi.fn()
const mockRpc = vi.fn()
let role = 'admin'

vi.mock('@clerk/nextjs/server', () => ({ auth: () => mockAuth() }))
// 2611-DEV-869: products and events the route resolves the pass's product from.
const EVENT = '22222222-2222-4222-8222-222222222222'
let products: { id: string; kind: string; event_id: string | null; series_key: string | null }[] = []
let eventSeries: string | null = null

vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {}
      Object.assign(q, {
        select: () => q, eq: () => q, neq: () => q,
        single: async () => ({ data: { id: 'p_admin', role } }),
        maybeSingle: async () => ({ data: table === 'calendar_events' ? { series_key: eventSeries } : null, error: null }),
        then: (resolve: (v: unknown) => void) => resolve({ data: products, error: null }),
      })
      return q
    },
    rpc: (...args: unknown[]) => mockRpc(...args),
  }),
}))

const { POST } = await import('./route')

const valid = {
  event_id: EVENT,
  name: ' Ann ',
  email: 'ann@example.com',
  entries: 2,
  expires_at: new Date(Date.now() + 86_400_000).toISOString(),
}
const post = (body: unknown) =>
  POST(new Request('http://localhost/api', { method: 'POST', body: JSON.stringify(body) }))

beforeEach(() => {
  role = 'admin'
  products = [
    { id: 'pack', kind: 'pack', event_id: EVENT, series_key: null },
    { id: 'single', kind: 'single', event_id: EVENT, series_key: null },
    { id: 'tue', kind: 'single', event_id: null, series_key: 'tuesday' },
  ]
  eventSeries = null
  mockAuth.mockReset().mockResolvedValue({ userId: 'u1' })
  mockRpc.mockReset().mockResolvedValue({
    data: { id: 'pass', unlock_code: 'ABCD2345', qr_token: 'secret', holder_name: 'Ann', entries_total: 2, expires_at: valid.expires_at },
    error: null,
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('POST /api/admin/tickets/complimentary', () => {
  it('refuses a signed-out caller', async () => {
    mockAuth.mockResolvedValue({ userId: null })
    expect((await post(valid)).status).toBe(401)
    expect(mockRpc).not.toHaveBeenCalled()
  })

  it.each(['core', 'member', 'guest'])('refuses %s', async (r) => {
    role = r
    expect((await post(valid)).status).toBe(403)
    expect(mockRpc).not.toHaveBeenCalled()
  })

  it.each([
    ['no body', null],
    ['event', { ...valid, event_id: 'x' }],
    ['series', { name: 'Ann', email: 'ann@example.com', entries: 1, expires_at: valid.expires_at, series_key: 'Bad Key' }],
    ['event and series', { ...valid, series_key: 'tuesday' }],
    ['no target', { name: 'Ann', email: 'ann@example.com', entries: 1, expires_at: valid.expires_at }],
    ['name', { ...valid, name: '  ' }],
    ['email', { ...valid, email: 'ann' }],
    ['entries', { ...valid, entries: 0 }],
    ['fractional entries', { ...valid, entries: 1.5 }],
    ['too many entries', { ...valid, entries: 101 }],
    ['past expiry', { ...valid, expires_at: '2020-01-01T00:00:00Z' }],
    ['bad expiry', { ...valid, expires_at: 'soon' }],
  ])('rejects an invalid %s', async (_label, body) => {
    expect((await post(body)).status).toBe(400)
    expect(mockRpc).not.toHaveBeenCalled()
  })

  it('issues the pass as the calling admin and never returns the QR token', async () => {
    const res = await post(valid)
    expect(res.status).toBe(201)
    expect(await res.json()).toMatchObject({ unlock_code: 'ABCD2345' })
    expect(JSON.stringify(await (await post(valid)).json())).not.toContain('secret')
    expect(mockRpc).toHaveBeenCalledWith(
      'issue_complimentary_pass',
      expect.objectContaining({ p_actor: 'p_admin', p_name: 'Ann', p_entries: 2 }),
    )
  })

  it("issues on the event's own single before its pack", async () => {
    await post(valid)
    expect(mockRpc).toHaveBeenCalledWith('issue_complimentary_pass', expect.objectContaining({ p_product_id: 'single' }))
  })

  it("falls back to the event's series, and takes a series directly", async () => {
    products = products.filter((p) => p.series_key !== null)
    eventSeries = 'tuesday'
    expect((await post(valid)).status).toBe(201)
    expect(mockRpc).toHaveBeenLastCalledWith('issue_complimentary_pass', expect.objectContaining({ p_product_id: 'tue' }))
    expect((await post({ ...valid, event_id: undefined, series_key: 'tuesday' })).status).toBe(201)
    expect(mockRpc).toHaveBeenLastCalledWith('issue_complimentary_pass', expect.objectContaining({ p_product_id: 'tue' }))
  })

  it('answers 404 when the event or series has no paid product', async () => {
    products = []
    eventSeries = 'tuesday'
    expect((await post(valid)).status).toBe(404)
    expect(mockRpc).not.toHaveBeenCalled()
  })

  it('maps an unknown product to 404 and an unexpected error to 500', async () => {
    mockRpc.mockResolvedValue({ data: null, error: { code: 'TK011', message: '' } })
    expect((await post(valid)).status).toBe(404)
    mockRpc.mockResolvedValue({ data: null, error: { code: 'XX000', message: 'private detail' } })
    const res = await post(valid)
    expect(res.status).toBe(500)
    expect(await res.text()).not.toContain('private detail')
  })
})
