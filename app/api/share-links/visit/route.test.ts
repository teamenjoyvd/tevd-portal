import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockAuth = vi.fn()
const mockSlot = vi.fn()
const mockRpc = vi.fn()
let profile: { id: string } | null

vi.mock('@clerk/nextjs/server', () => ({ auth: () => mockAuth() }))
vi.mock('@/lib/rate-limit', () => ({ consumeShareVisitSlot: (ip: string) => mockSlot(ip) }))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: () => {
      const q: Record<string, unknown> = {}
      Object.assign(q, { select: () => q, eq: () => q, maybeSingle: async () => ({ data: profile, error: null }) })
      return q
    },
    rpc: (...a: unknown[]) => mockRpc(...a),
  }),
}))

const { POST } = await import('./route')
const post = (b: unknown, headers: Record<string, string> = { 'x-forwarded-for': '1.2.3.4, 5.6.7.8', 'user-agent': 'Firefox' }) =>
  POST(new Request('http://x', { method: 'POST', body: typeof b === 'string' ? b : JSON.stringify(b), headers }))

beforeEach(() => {
  profile = null
  mockAuth.mockReset().mockResolvedValue({ userId: null })
  mockSlot.mockReset().mockResolvedValue(true)
  mockRpc.mockReset().mockResolvedValue({ data: true, error: null })
})

describe('POST /api/share-links/visit', () => {
  it('records a guest open with the first forwarded IP and the user agent', async () => {
    const res = await post({ token: 'abc' })
    expect(res.status).toBe(204)
    expect(mockSlot).toHaveBeenCalledWith('1.2.3.4')
    expect(mockRpc).toHaveBeenCalledWith('record_share_link_visit', {
      p_token: 'abc', p_ip: '1.2.3.4', p_user_agent: 'Firefox', p_profile_id: null,
    })
  })

  it('passes a signed-in member by profile, so the database can skip the owner', async () => {
    mockAuth.mockResolvedValue({ userId: 'user_1' })
    profile = { id: 'p1' }
    await post({ token: 'abc' })
    expect(mockRpc).toHaveBeenCalledWith('record_share_link_visit', expect.objectContaining({ p_profile_id: 'p1' }))
  })

  it('records nothing once the IP is over its limit, and still answers 204', async () => {
    mockSlot.mockResolvedValue(false)
    const res = await post({ token: 'abc' })
    expect(res.status).toBe(204)
    expect(mockRpc).not.toHaveBeenCalled()
  })

  it('ignores a bad body without touching the limiter', async () => {
    for (const b of ['not json', {}, { token: '' }, { token: 'x'.repeat(201) }]) {
      expect((await post(b)).status).toBe(204)
    }
    expect(mockSlot).not.toHaveBeenCalled()
    expect(mockRpc).not.toHaveBeenCalled()
  })

  it('answers 204 when the database refuses, so tokens cannot be probed', async () => {
    mockRpc.mockResolvedValue({ data: null, error: { code: 'XX000', message: 'boom' } })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await post({ token: 'abc' })).status).toBe(204)
  })

  it('records an open of a personal /bp link (2612-DEV-1027)', async () => {
    expect((await post({ bp: 'abcd2345' })).status).toBe(204)
    expect(mockRpc).toHaveBeenCalledWith('record_bp_link_open', {
      p_code: 'abcd2345', p_ip: '1.2.3.4', p_user_agent: 'Firefox', p_profile_id: null,
    })
  })

  it('ignores a malformed /bp code', async () => {
    for (const b of [{ bp: 'ABC' }, { bp: 'abcd23456' }, { bp: '../x' }]) expect((await post(b)).status).toBe(204)
    expect(mockRpc).not.toHaveBeenCalled()
  })

  it('keys a request with no forwarded IP as unknown', async () => {
    await post({ token: 'abc' }, {})
    expect(mockSlot).toHaveBeenCalledWith('unknown')
  })
})
