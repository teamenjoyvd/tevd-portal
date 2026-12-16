import { beforeEach, describe, expect, it, vi } from 'vitest'

// The real dispatcher; Resend and the database are faked.

const h = vi.hoisted(() => ({ send: vi.fn(), inserted: [] as Record<string, unknown>[] }))

vi.mock('resend', () => ({ Resend: class { emails = { send: h.send } } }))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({ from: () => ({ insert: async (row: Record<string, unknown>) => { h.inserted.push(row); return { error: null } } }) }),
}))

const { resendCopy, sendTransactionalEmail } = await import('./send')
const base = { to: 'ann@example.com', subject: 's', html: '<p>x</p>', template: 'ticket_link' }

beforeEach(() => {
  vi.stubEnv('RESEND_API_KEY', 're_test')
  h.inserted = []
  h.send.mockReset().mockResolvedValue({ data: { id: 're_1' }, error: null })
})

describe('sendTransactionalEmail log row (ADR-022)', () => {
  it('names the admission the email was for', async () => {
    await sendTransactionalEmail({ ...base, admissionId: 'adm-1' })
    expect(h.inserted).toEqual([
      expect.objectContaining({ resend_id: 're_1', status: 'sent', admission_id: 'adm-1' }),
    ])
  })

  it('writes no registration_id (2612-DEV-950: the column is gone)', async () => {
    await sendTransactionalEmail({ ...base, admissionId: 'adm-1' })
    expect(h.inserted[0]).not.toHaveProperty('registration_id')
  })

  it('leaves the admission empty for mail that is not about a person’s place', async () => {
    await sendTransactionalEmail(base)
    expect(h.inserted[0]).toMatchObject({ admission_id: null })
  })
})

describe('the copy kept for resending (2612-DEV-1058)', () => {
  const fail = () => h.send.mockResolvedValue({ data: null, error: { message: 'down' } })

  it('keeps subject and HTML with a failed notification', async () => {
    fail()
    await sendTransactionalEmail({ ...base, template: 'payment_status', meta: { payment_id: 'p1' } })
    expect(h.inserted[0].payload).toEqual({ payment_id: 'p1', resend: { subject: 's', html: '<p>x</p>' } })
    expect(resendCopy(h.inserted[0].payload)).toEqual({ subject: 's', html: '<p>x</p>' })
  })

  it('keeps nothing once sent', async () => {
    await sendTransactionalEmail({ ...base, template: 'payment_status', meta: { payment_id: 'p1' } })
    expect(h.inserted[0].payload).toEqual({ payment_id: 'p1' })
  })

  it.each(['ticket_link', 'ticket_pass', 'ticket_device_code'])('never keeps a code, ticket or personal link: %s', async (template) => {
    fail()
    await sendTransactionalEmail({ ...base, template })
    expect(h.inserted[0].payload).toEqual({})
  })

  it('reads no copy from an old row', () => {
    for (const p of [null, {}, { resend: {} }, { resend: { subject: 's' } }]) expect(resendCopy(p)).toBeNull()
  })
})
