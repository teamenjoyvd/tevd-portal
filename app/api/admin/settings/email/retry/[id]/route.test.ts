import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ send: vi.fn(), log: {} as Record<string, unknown>, enabled: true as unknown, updates: [] as unknown[] }))

vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: 'user_1' }) }))
vi.mock('@/lib/supabase/guards', () => ({ requireAdmin: async () => null }))
vi.mock('@/lib/email/send', async (original) => ({
  ...(await original<typeof import('@/lib/email/send')>()),
  getEmailConfig: async () => ({ enabled: h.enabled }),
  sendTransactionalEmail: h.send,
}))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: (table: string) => ({
      select: () => ({ eq: () => ({ single: async () => ({ data: h.log, error: null }) }) }),
      update: (patch: unknown) => ({ eq: async () => { h.updates.push([table, patch]); return { error: null } } }),
    }),
  }),
}))

import { POST } from './route'

const retry = () => POST(new Request('http://x', { method: 'POST' }), { params: Promise.resolve({ id: 'l1' }) })
const copy = { subject: 'Payment declined', html: '<p>The real email</p>' }

beforeEach(() => {
  h.send.mockReset().mockResolvedValue({ sent: true })
  h.enabled = true
  h.updates = []
  h.log = { id: 'l1', status: 'failed', queue_id: null, recipient: 'ann@example.com', template: 'payment_status', payload: { payment_id: 'p1', resend: copy } }
})

describe('POST /api/admin/settings/email/retry/[id] (2612-DEV-1058)', () => {
  it('sends the same subject and content, then drops the copy', async () => {
    expect((await retry()).status).toBe(200)
    expect(h.send).toHaveBeenCalledWith({ to: 'ann@example.com', ...copy, template: 'payment_status', meta: { payment_id: 'p1' } })
    expect(h.updates).toEqual([['notification_delivery_log', { payload: { payment_id: 'p1' } }]])
  })

  it('sends nothing when the content was not kept', async () => {
    h.log.payload = { payment_id: 'p1' }
    expect((await retry()).status).toBe(409)
    expect(h.send).not.toHaveBeenCalled()
  })

  it('respects the master switch', async () => {
    h.enabled = false
    expect((await retry()).status).toBe(409)
    expect(h.send).not.toHaveBeenCalled()
  })

  it('says so when it fails again, and keeps the copy', async () => {
    h.send.mockResolvedValue({ sent: false, error: 'down' })
    expect((await retry()).status).toBe(502)
    expect(h.updates).toEqual([])
  })

  it('puts a queued email back in the queue', async () => {
    h.log.queue_id = 'q1'
    expect((await retry()).status).toBe(200)
    expect(h.updates).toEqual([['notification_queue', expect.objectContaining({ status: 'pending', attempts: 0 })]])
    expect(h.send).not.toHaveBeenCalled()
  })
})
