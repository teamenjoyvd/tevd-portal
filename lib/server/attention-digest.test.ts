import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { EventAttention } from './event-attention'

const listEventAttention = vi.fn()
const sendNotificationEmail = vi.fn()
vi.mock('./event-attention', () => ({ listEventAttention: (...a: unknown[]) => listEventAttention(...a) }))
vi.mock('@/lib/email/send', () => ({ sendNotificationEmail: (...a: unknown[]) => sendNotificationEmail(...a) }))
vi.mock('@/lib/utils/base-url', () => ({ getBaseUrl: async () => 'https://portal.test' }))
const getUser = vi.fn()
vi.mock('@clerk/nextjs/server', () => ({ clerkClient: async () => ({ users: { getUser: (id: string) => getUser(id) } }) }))

import { digestLines, sendAttentionDigest } from './attention-digest'
import { digestLineText } from '@/lib/email/templates/AdminAttentionDigestEmail'

const empty: EventAttention = { failed: [], restored: [], refunds: [], journey: [], zoom: [], estimated: [], email_tracking_ok: true }
const start = '2026-12-03T17:00:00Z'

describe('digestLines (2612-DEV-960)', () => {
  it('is empty when nothing needs attention, even with informational items', () => {
    expect(digestLines({ ...empty, restored: [{ id: 'r', title: 'R', start_time: start, cancel_finalised_at: start }], estimated: [{ id: 'e', title: 'E', start_time: start }] }, 'https://portal.test')).toEqual([])
  })

  it('lists each problem with a link to its hub or the calendar', () => {
    const lines = digestLines({
      ...empty,
      email_tracking_ok: false,
      failed: [{ id: 'f1', title: 'Cancelled one', start_time: start, cancelled_at: start, errors: [] }],
      journey: [{ id: 'j1', title: 'Training', start_time: start, no_email: 2, zoom_failed: 1, unfilled_roles: 0 }],
      refunds: [{ pass_id: 'p', event_id: 'f1', event_title: 'x', holder_name: 'h', holder_email: 'h@x', total_cents: 1000, currency: 'eur', stripe_url: 's' }],
      zoom: [{ webinar_id: 'w', topic: 't', start_time: null, status: 'new', reason: null }],
    }, 'https://portal.test')
    expect(lines.map((l) => l.kind)).toEqual(['tracking_off', 'cancel_unfinished', 'event', 'refunds', 'zoom'])
    expect(lines[2].url).toBe('https://portal.test/admin/calendar/j1')
    expect(lines[3].url).toBe('https://portal.test/admin/calendar')
  })

  it('says only the counts that are not zero, in both languages', () => {
    const [line] = digestLines({ ...empty, journey: [{ id: 'j1', title: 'Training', start_time: start, no_email: 2, zoom_failed: 0, unfilled_roles: 1 }] }, 'https://portal.test')
    expect(digestLineText(line, 'en')).toBe('Training · 03.12.2026, 19:00: 2 with no email received, 1 roles open')
    expect(digestLineText(line, 'bg')).toContain('2 без получен имейл')
    expect(digestLineText(line, 'en')).not.toContain('Zoom')
  })
})

describe('sendAttentionDigest', () => {
  beforeEach(() => { listEventAttention.mockReset(); sendNotificationEmail.mockReset() })

  type Admin = { id: string; first_name: string | null; contact_email: string | null; clerk_id?: string | null }
  const supabase = (admins: Admin[]) => {
    const chain = { select: () => chain, eq: async () => ({ data: admins.map((a) => ({ clerk_id: null, ...a })), error: null }) }
    return { from: vi.fn(() => chain) } as never
  }

  it('sends nothing and reads no admins when the list is empty', async () => {
    listEventAttention.mockResolvedValue(empty)
    const sb = supabase([{ id: 'a', first_name: 'Ana', contact_email: 'a@x.test' }])
    expect(await sendAttentionDigest(sb)).toEqual({ lines: 0, sent: 0 })
    expect(sendNotificationEmail).not.toHaveBeenCalled()
  })

  it('sends one email per admin with their profile, so their preferences apply', async () => {
    listEventAttention.mockResolvedValue({ ...empty, email_tracking_ok: false })
    const sb = supabase([{ id: 'a', first_name: 'Ana', contact_email: 'a@x.test' }, { id: 'b', first_name: null, contact_email: 'b@x.test' }])
    expect(await sendAttentionDigest(sb)).toEqual({ lines: 1, sent: 2 })
    expect(sendNotificationEmail).toHaveBeenCalledWith(expect.objectContaining({
      to: 'a@x.test', template: 'admin_attention_digest', recipientProfileId: 'a', subject: 'Внимание / Needs attention: 1',
    }))
  })

  it('falls back to the Clerk address for an admin without a contact email, and skips one with neither', async () => {
    listEventAttention.mockResolvedValue({ ...empty, email_tracking_ok: false })
    getUser.mockResolvedValue({ primaryEmailAddress: { emailAddress: 'clerk@x.test' } })
    const sb = supabase([
      { id: 'a', first_name: 'Ana', contact_email: null, clerk_id: 'user_a' },
      { id: 'b', first_name: 'Bo', contact_email: '  ', clerk_id: null },
    ])
    expect(await sendAttentionDigest(sb)).toEqual({ lines: 1, sent: 1 })
    expect(getUser).toHaveBeenCalledWith('user_a')
    expect(sendNotificationEmail).toHaveBeenCalledWith(expect.objectContaining({ to: 'clerk@x.test', recipientProfileId: 'a' }))
  })
})
