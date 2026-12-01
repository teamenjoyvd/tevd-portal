import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls: [string, ...unknown[]][] = []
let trackingOk: boolean | null = true

vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: 'user_1' }) }))
vi.mock('@/lib/supabase/guards', () => ({ requireAdmin: async () => null }))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => {
    const chain: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'not', 'order', 'range']) {
      chain[m] = (...args: unknown[]) => { calls.push([m, ...args]); return chain }
    }
    chain.then = (res: (v: unknown) => unknown) =>
      res({ data: [{ id: 'l1', delivered_at: null, bounced_at: '2026-12-01T10:00:00Z' }], count: 1, error: null })
    return {
      from: () => chain,
      rpc: async () => ({ data: trackingOk, error: null }),
    }
  },
}))

import { GET } from './route'

beforeEach(() => { calls.length = 0; trackingOk = true })

describe('GET /api/admin/email-log (2612-DEV-960)', () => {
  it('reads the delivery columns', async () => {
    await GET(new Request('http://x/api/admin/email-log'))
    expect(String(calls.find((c) => c[0] === 'select')?.[1])).toContain('delivered_at, bounced_at')
  })

  it('filters bounced by the webhook column, not by send status', async () => {
    await GET(new Request('http://x/api/admin/email-log?status=bounced'))
    expect(calls).toContainEqual(['not', 'bounced_at', 'is', null])
    expect(calls).not.toContainEqual(['eq', 'status', 'bounced'])
  })

  it('still filters a send status the old way', async () => {
    await GET(new Request('http://x/api/admin/email-log?status=failed'))
    expect(calls).toContainEqual(['eq', 'status', 'failed'])
  })

  it('says when tracking is off', async () => {
    trackingOk = false
    const body = await (await GET(new Request('http://x/api/admin/email-log'))).json()
    expect(body.tracking_ok).toBe(false)
    expect(body.rows[0].bounced_at).toBe('2026-12-01T10:00:00Z')
  })
})
