import { beforeEach, describe, expect, it, vi } from 'vitest'

// The real dispatcher; Resend and the database are faked.

const h = vi.hoisted(() => ({ send: vi.fn(), inserted: [] as Record<string, unknown>[] }))

vi.mock('resend', () => ({ Resend: class { emails = { send: h.send } } }))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({ from: () => ({ insert: async (row: Record<string, unknown>) => { h.inserted.push(row); return { error: null } } }) }),
}))

const { sendTransactionalEmail } = await import('./send')
const base = { to: 'ann@example.com', subject: 's', html: '<p>x</p>', template: 'ticket_link' }

beforeEach(() => {
  vi.stubEnv('RESEND_API_KEY', 're_test')
  h.inserted = []
  h.send.mockReset().mockResolvedValue({ data: { id: 're_1' }, error: null })
})

describe('sendTransactionalEmail log row (ADR-022)', () => {
  it('names the admission or registration the email was for', async () => {
    await sendTransactionalEmail({ ...base, admissionId: 'adm-1' })
    await sendTransactionalEmail({ ...base, registrationId: 'reg-1' })
    expect(h.inserted).toEqual([
      expect.objectContaining({ resend_id: 're_1', status: 'sent', admission_id: 'adm-1', registration_id: null }),
      expect.objectContaining({ resend_id: 're_1', status: 'sent', admission_id: null, registration_id: 'reg-1' }),
    ])
  })

  it('leaves both empty for mail that is not about a person’s place', async () => {
    await sendTransactionalEmail(base)
    expect(h.inserted[0]).toMatchObject({ admission_id: null, registration_id: null })
  })
})
