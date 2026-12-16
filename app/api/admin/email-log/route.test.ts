import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls: [string, ...unknown[]][] = []
let trackingOk: boolean | null = true
const row = { id: 'l1', status: 'sent', queue_id: null, payload: {}, delivered_at: null, bounced_at: '2026-12-01T10:00:00Z' }
let rows: Record<string, unknown>[] = [row]

vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: 'user_1' }) }))
vi.mock('@/lib/supabase/guards', () => ({ requireAdmin: async () => null }))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => {
    const chain: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'not', 'order', 'range']) {
      chain[m] = (...args: unknown[]) => { calls.push([m, ...args]); return chain }
    }
    chain.then = (res: (v: unknown) => unknown) =>
      res({ data: rows, count: 1, error: null })
    return {
      from: () => chain,
      rpc: async () => ({ data: trackingOk, error: null }),
    }
  },
}))

import { GET } from './route'

beforeEach(() => { calls.length = 0; trackingOk = true; rows = [row] })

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

  it('offers Retry only where something can be sent, and never returns the kept email (2612-DEV-1058)', async () => {
    const failed = { ...row, status: 'failed' }
    rows = [failed, { ...failed, queue_id: 'q1' }, { ...failed, payload: { resend: { subject: 's', html: '<p>secret</p>' } } }, row]
    const body = await (await GET(new Request('http://x/api/admin/email-log'))).json()
    expect(body.rows.map((r: { can_retry: boolean }) => r.can_retry)).toEqual([false, true, true, false])
    expect(JSON.stringify(body)).not.toContain('secret')
  })
})
