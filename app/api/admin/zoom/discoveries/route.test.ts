/**
 * 2612-DEV-917: "Check Zoom now" and Ignore. Discovery itself is tested in
 * lib/server/zoom/discovery.test.ts; here only the route's guards and wiring.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

let userId: string | null = 'clerk_admin'
let role = 'admin'
let configured = true
const discoverWebinars = vi.fn(async () => ({ seen: 2, firstSeen: 1, fresh: 1, refused: 0 }))
const setIgnored = vi.fn(async (_s: unknown, id: string, _ignored: boolean) => id === '111111111')

vi.mock('@clerk/nextjs/server', () => ({ auth: async () => ({ userId }) }))
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({}) }))
vi.mock('@/lib/supabase/guards', () => ({
  getCallerContext: async () =>
    role === 'admin' ? { guard: null } : { guard: Response.json({ error: 'Forbidden' }, { status: 403 }) },
}))
vi.mock('@/lib/server/zoom/client', () => ({
  isZoomConfigured: () => configured,
  ZoomError: class ZoomError extends Error {},
}))
vi.mock('@/lib/server/zoom/discovery', () => ({
  discoverWebinars: () => discoverWebinars(),
  setIgnored: (s: unknown, id: string, ignored: boolean) => setIgnored(s, id, ignored),
}))

const { POST } = await import('./route')
const post = (body: unknown) => POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }))

beforeEach(() => {
  userId = 'clerk_admin'
  role = 'admin'
  configured = true
  discoverWebinars.mockClear()
  setIgnored.mockClear()
})

describe('POST /api/admin/zoom/discoveries', () => {
  it('is for signed-in admins only', async () => {
    userId = null
    expect((await post({ action: 'check' })).status).toBe(401)
    userId = 'clerk_member'
    role = 'member'
    expect((await post({ action: 'check' })).status).toBe(403)
    expect(discoverWebinars).not.toHaveBeenCalled()
  })

  it('runs discovery on Check Zoom now', async () => {
    const res = await post({ action: 'check' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ seen: 2, firstSeen: 1, fresh: 1, refused: 0 })
  })

  it('says so when Zoom is not set up', async () => {
    configured = false
    expect((await post({ action: 'check' })).status).toBe(503)
  })

  it('ignores and brings back a webinar, 404 when there is nothing to change', async () => {
    expect((await post({ action: 'ignore', webinar_id: '111111111' })).status).toBe(200)
    expect(setIgnored).toHaveBeenLastCalledWith(expect.anything(), '111111111', true)
    expect((await post({ action: 'unignore', webinar_id: '111111111' })).status).toBe(200)
    expect(setIgnored).toHaveBeenLastCalledWith(expect.anything(), '111111111', false)
    expect((await post({ action: 'ignore', webinar_id: '999999999' })).status).toBe(404)
  })

  it('refuses a malformed request', async () => {
    expect((await post({ action: 'ignore', webinar_id: 'abc' })).status).toBe(400)
    expect((await post({ action: 'drop' })).status).toBe(400)
  })
})
