import { beforeEach, describe, expect, it, vi } from 'vitest'

// 2612-DEV-1004: the email_config master switch fails closed on anything but
// boolean true. The config row is JSONB cast to EmailConfig, so it can hold a
// string or a number.

const h = vi.hoisted(() => ({ send: vi.fn(), config: null as unknown }))

vi.mock('resend', () => ({ Resend: class { emails = { send: h.send } } }))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        single: async () => ({ data: table === 'notification_config' ? { value: h.config } : null, error: null }),
        insert: async () => ({ error: null }),
      }
      return chain
    },
  }),
}))

const payload = { to: 'ann@example.com', subject: 's', html: '<p>x</p>', template: 'payment_status' }

beforeEach(() => {
  vi.resetModules()
  vi.stubEnv('RESEND_API_KEY', 're_test')
  h.send.mockReset().mockResolvedValue({ data: { id: 're_1' }, error: null })
})

async function sendWith(enabled: unknown) {
  h.config = { enabled, notification_types: {}, alert_recipient: '' }
  const { sendNotificationEmail } = await import('./send')
  await sendNotificationEmail(payload)
}

describe('sendNotificationEmail master switch', () => {
  it('sends when enabled is boolean true', async () => {
    await sendWith(true)
    expect(h.send).toHaveBeenCalledTimes(1)
  })

  it.each([false, 'true', 'false', 1, null])('sends nothing when enabled is %j', async (enabled) => {
    await sendWith(enabled)
    expect(h.send).not.toHaveBeenCalled()
  })
})
