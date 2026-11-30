import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Webhook } from 'svix'

// The real route and svix verification over an in-memory log table.

type Row = Record<string, unknown>
const h = vi.hoisted(() => ({ rows: [] as Row[], fail: false }))

vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: () => {
      let patch: Row = {}
      let rows = h.rows
      const q = {
        update: (p: Row) => { patch = p; return q },
        eq: (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === v); return q },
        is: (k: string, v: unknown) => { rows = rows.filter((r) => (r[k] ?? null) === v); return q },
        then: (ok: (v: unknown) => void) => {
          if (h.fail) return ok({ error: { code: 'XX000' } })
          for (const r of rows) Object.assign(r, patch)
          ok({ error: null })
        },
      }
      return q
    },
  }),
}))

const SECRET = 'whsec_' + Buffer.from('test-secret-for-resend-webhook-0001').toString('base64')
const { POST } = await import('./route')

function signed(event: unknown, secret = SECRET) {
  const body = JSON.stringify(event)
  const id = `msg_${Math.random().toString(36).slice(2)}`
  const now = new Date()
  const signature = new Webhook(secret).sign(id, now, body)
  return new Request('http://x/api/webhooks/resend', {
    method: 'POST',
    body,
    headers: { 'svix-id': id, 'svix-timestamp': String(Math.floor(now.getTime() / 1000)), 'svix-signature': signature },
  })
}
const evt = (type: string, emailId: string, createdAt: string) => ({ type, created_at: createdAt, data: { email_id: emailId, to: ['ann@example.com'] } })

beforeEach(() => {
  vi.stubEnv('RESEND_WEBHOOK_SECRET', SECRET)
  h.fail = false
  h.rows = [
    { id: 'log1', resend_id: 're_1', delivered_at: null, bounced_at: null },
    { id: 'log2', resend_id: 're_2', delivered_at: null, bounced_at: null },
  ]
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('POST /api/webhooks/resend', () => {
  it('stamps delivery on the matching row only', async () => {
    const res = await POST(signed(evt('email.delivered', 're_1', '2026-12-01T10:00:00.000Z')))
    expect(res.status).toBe(200)
    expect(h.rows[0].delivered_at).toBe('2026-12-01T10:00:00.000Z')
    expect(h.rows[1].delivered_at).toBeNull()
  })

  it('keeps the first delivery time when Resend repeats itself', async () => {
    await POST(signed(evt('email.delivered', 're_1', '2026-12-01T10:00:00.000Z')))
    await POST(signed(evt('email.delivered', 're_1', '2026-12-01T11:00:00.000Z')))
    expect(h.rows[0].delivered_at).toBe('2026-12-01T10:00:00.000Z')
  })

  it('records a bounce, and a complaint as a bounce, beside a delivery', async () => {
    await POST(signed(evt('email.delivered', 're_1', '2026-12-01T10:00:00.000Z')))
    await POST(signed(evt('email.bounced', 're_1', '2026-12-01T10:05:00.000Z')))
    await POST(signed(evt('email.complained', 're_2', '2026-12-01T10:06:00.000Z')))
    expect(h.rows[0]).toMatchObject({ delivered_at: '2026-12-01T10:00:00.000Z', bounced_at: '2026-12-01T10:05:00.000Z' })
    expect(h.rows[1]).toMatchObject({ delivered_at: null, bounced_at: '2026-12-01T10:06:00.000Z' })
  })

  it('ignores an id it never logged, and events it does not track', async () => {
    for (const e of [evt('email.delivered', 're_unknown', '2026-12-01T10:00:00.000Z'), evt('email.opened', 're_1', '2026-12-01T10:00:00.000Z'), evt('email.clicked', 're_1', '2026-12-01T10:00:00.000Z')]) {
      expect((await POST(signed(e))).status).toBe(200)
    }
    expect(h.rows.every((r) => r.delivered_at === null && r.bounced_at === null)).toBe(true)
  })

  it('rejects a bad signature and missing headers, and writes nothing', async () => {
    const forged = signed(evt('email.delivered', 're_1', '2026-12-01T10:00:00.000Z'), 'whsec_' + Buffer.from('some-other-secret-0000000000').toString('base64'))
    expect((await POST(forged)).status).toBe(401)
    expect((await POST(new Request('http://x', { method: 'POST', body: '{}' }))).status).toBe(400)
    expect(h.rows[0].delivered_at).toBeNull()
  })

  it('refuses to run without its secret', async () => {
    vi.stubEnv('RESEND_WEBHOOK_SECRET', '')
    expect((await POST(signed(evt('email.delivered', 're_1', '2026-12-01T10:00:00.000Z')))).status).toBe(500)
  })

  it('asks Resend to retry when the write fails', async () => {
    h.fail = true
    expect((await POST(signed(evt('email.delivered', 're_1', '2026-12-01T10:00:00.000Z')))).status).toBe(500)
  })
})
