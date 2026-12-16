import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ send: vi.fn(), userId: 'user_1' as string | null, guard: null as Response | null, room: true }))
vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId: h.userId }) }))
vi.mock('@/lib/supabase/guards', () => ({ requireAdmin: async () => h.guard }))
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))
vi.mock('@/lib/rate-limit', () => ({ consumeEmailCap: async () => h.room }))
vi.mock('@/lib/email/send', () => ({ sendTransactionalEmail: h.send }))
vi.mock('@/lib/utils/base-url', () => ({ getBaseUrl: async () => 'https://portal.example' }))

import { POST } from './route'

const ask = (over: object = {}) =>
  POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ id: 'reminder-in-person', lang: 'bg', to: ' ann@example.com ', ...over }) }))

beforeEach(() => {
  h.send.mockReset().mockResolvedValue({ sent: true })
  h.userId = 'user_1'
  h.guard = null
  h.room = true
})

describe('POST /api/admin/settings/email/test (2612-DEV-1070)', () => {
  it('sends the email in the language asked, marked as a test, with its QR code', async () => {
    expect((await ask()).status).toBe(200)
    const mail = h.send.mock.calls[0][0]
    expect(mail).toMatchObject({ to: 'ann@example.com', subject: '[Тест 10/47] Днес в 19:30: Среща DreamTeam', template: 'email_test' })
    expect(mail.html).toContain('cid:ticket-qr')
    expect(mail.attachments).toHaveLength(1)
  })
  it('in English, and no attachment when the email has no QR code', async () => {
    await ask({ id: 'reminder-online', lang: 'en' })
    expect(h.send.mock.calls[0][0]).toMatchObject({ subject: '[Test 9/47] Today at 19:30: Среща DreamTeam', attachments: undefined })
  })
  it.each([
    ['nobody signed in', () => { h.userId = null }, {}, 401],
    ['not an admin', () => { h.guard = new Response(null, { status: 403 }) }, {}, 403],
    ['a bad address', () => {}, { to: 'ann' }, 400],
    ['an unknown language', () => {}, { lang: 'de' }, 400],
    ['an unknown email', () => {}, { id: 'nope' }, 404],
    ['too many', () => { h.room = false }, {}, 429],
  ])('sends nothing: %s', async (_label, arrange, over, status) => {
    arrange()
    expect((await ask(over)).status).toBe(status)
    expect(h.send).not.toHaveBeenCalled()
  })
  it.each([[undefined, false], [59, false], [60, true]])('%s emails used today: stop is %s', async (usedToday, stop) => {
    h.send.mockResolvedValue({ sent: true, usedToday })
    expect(await (await ask()).json()).toEqual({ success: true, stop })
  })
  it('says so when the email did not leave', async () => {
    h.send.mockResolvedValue({ sent: false, error: 'down' })
    expect((await ask()).status).toBe(502)
  })
})
