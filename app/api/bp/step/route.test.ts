import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockSlot = vi.fn()
const mockRpc = vi.fn()
let cookie: string | undefined

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => (cookie === undefined ? undefined : { value: cookie }) }) }))
vi.mock('@/lib/rate-limit', () => ({ consumeBpStepSlot: (ip: string) => mockSlot(ip) }))
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({ rpc: (...a: unknown[]) => mockRpc(...a) }) }))

const { POST } = await import('./route')
const post = (b: unknown) =>
  POST(new Request('http://x', { method: 'POST', body: JSON.stringify(b), headers: { 'x-forwarded-for': '1.2.3.4', 'user-agent': 'Phone' } }))
const EVENT = '11111111-1111-4111-8111-111111111111'
const DEVICE = '22222222-2222-4222-8222-222222222222'

beforeEach(() => {
  cookie = undefined
  mockSlot.mockReset().mockResolvedValue(true)
  mockRpc.mockReset().mockResolvedValue({ data: null, error: null })
})

describe('POST /api/bp/step (2612-DEV-1028)', () => {
  it('logs an anonymous open with the link code', async () => {
    expect((await post({ step: 'opened', event: EVENT, code: 'abcd2345' })).status).toBe(204)
    expect(mockRpc).toHaveBeenCalledWith('bp_log_step', expect.objectContaining({
      p_step: 'opened', p_event: EVENT, p_ip: '1.2.3.4', p_user_agent: 'Phone', p_device: null, p_code: 'abcd2345', p_error: null,
    }))
  })

  it('carries the device cookie once registered', async () => {
    cookie = DEVICE
    await post({ step: 'join_pressed', event: EVENT })
    expect(mockRpc).toHaveBeenCalledWith('bp_log_step', expect.objectContaining({ p_step: 'join_pressed', p_device: DEVICE }))
  })

  it('keeps only an error kind, and only on page errors', async () => {
    await post({ step: 'page_error', error: 'offline' })
    expect(mockRpc).toHaveBeenLastCalledWith('bp_log_step', expect.objectContaining({ p_error: 'offline' }))
    await post({ step: 'opened', error: 'offline' })
    expect(mockRpc).toHaveBeenLastCalledWith('bp_log_step', expect.objectContaining({ p_error: null }))
  })

  it('refuses steps only the server writes, and free-text errors', async () => {
    for (const b of [{ step: 'result' }, { step: 'submitted' }, { step: 'page_error', error: 'Cannot read name@example.com' }, { step: 'opened', event: 'x' }]) {
      expect((await post(b)).status).toBe(204)
    }
    expect(mockRpc).not.toHaveBeenCalled()
  })

  it('logs nothing past the IP limit', async () => {
    mockSlot.mockResolvedValue(false)
    await post({ step: 'opened' })
    expect(mockRpc).not.toHaveBeenCalled()
  })
})
