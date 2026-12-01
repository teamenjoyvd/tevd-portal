import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockAuth = vi.fn()
const mockImport = vi.fn()
const mockList = vi.fn()
let role = 'admin'

vi.mock('@clerk/nextjs/server', () => ({ auth: () => mockAuth() }))
vi.mock('@/lib/server/zoom/sessions', () => ({ importSeries: (...args: unknown[]) => mockImport(...args) }))
const mockMarkImported = vi.fn(async (..._args: unknown[]) => {})
vi.mock('@/lib/server/zoom/discovery', () => ({ markImported: (...args: unknown[]) => mockMarkImported(...args) }))
vi.mock('@/lib/server/zoom/client', async (original) => ({
  ...(await original<typeof import('@/lib/server/zoom/client')>()),
  listUpcomingWebinars: () => mockList(),
}))
const ok = (data: unknown) => ({ data, error: null })
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: (table: string) => {
      if (table === 'ticket_products') {
        return { select: () => ({ not: async () => ok([{ series_key: 'tuesday' }, { series_key: 'tuesday' }, { series_key: 'monday' }]) }) }
      }
      if (table === 'calendar_events') {
        return {
          select: () => ({
            // Newest first: the label of a series is its newest event's title.
            not: () => ({ order: async () => ok([{ series_key: 'tuesday', title: 'Tuesday training' }, { series_key: 'tuesday', title: 'Old' }, { series_key: 'friday', title: 'Friday' }]) }),
            in: async () => ok([{ zoom_event_ref: '12345678901', series_key: 'tuesday' }, { zoom_event_ref: '22222222222', series_key: null }]),
          }),
        }
      }
      return { select: () => ({ eq: () => ({ single: async () => ({ data: { id: 'p', role } }) }) }) }
    },
  }),
}))

const { ZoomError } = await import('@/lib/server/zoom/client')

const { GET, POST } = await import('./route')
const valid = { series_key: 'tuesday', zoom_id: '123 4567 8901', event_type: 'hybrid', in_person_capacity: null, online_capacity: 100 }
const post = (body: unknown) => POST(new Request('http://localhost/api', { method: 'POST', body: JSON.stringify(body) }))

beforeEach(() => {
  role = 'admin'
  mockAuth.mockReset().mockResolvedValue({ userId: 'u1' })
  mockImport.mockReset().mockResolvedValue({ ok: true, created: 1, updated: 0, future: 1, vanished: [] })
  mockMarkImported.mockReset().mockResolvedValue(undefined)
  mockList.mockReset().mockResolvedValue([
    { id: '12345678901', topic: 'Tuesday training', type: 9, start_time: '2026-12-01T17:00:00Z' },
    { id: '22222222222', topic: 'Night', type: 5, start_time: '2026-12-05T17:00:00Z' },
    { id: '33333333333', topic: 'New', type: 5 },
  ])
  for (const name of ['ZOOM_ACCOUNT_ID', 'ZOOM_CLIENT_ID', 'ZOOM_CLIENT_SECRET']) vi.stubEnv(name, 'x')
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => vi.unstubAllEnvs())

describe('/api/admin/zoom/series', () => {
  it('refuses a signed-out caller', async () => {
    mockAuth.mockResolvedValue({ userId: null })
    expect((await GET()).status).toBe(401)
    expect((await post(valid)).status).toBe(401)
  })

  it.each(['core', 'member', 'guest'])('refuses %s', async (r) => {
    role = r
    expect((await GET()).status).toBe(403)
    expect((await post(valid)).status).toBe(403)
    expect(mockImport).not.toHaveBeenCalled()
  })

  it('lists each series once, named by its newest event, and the webinars with what is linked', async () => {
    expect(await (await GET()).json()).toEqual({
      configured: true,
      series: [
        { key: 'friday', label: 'Friday' },
        { key: 'monday', label: 'monday' },
        { key: 'tuesday', label: 'Tuesday training' },
      ],
      webinars: [
        { id: '12345678901', topic: 'Tuesday training', type: 9, start_time: '2026-12-01T17:00:00Z', linked: 'tuesday' },
        { id: '22222222222', topic: 'Night', type: 5, start_time: '2026-12-05T17:00:00Z', linked: '' },
        { id: '33333333333', topic: 'New', type: 5, start_time: null, linked: null },
      ],
      webinars_error: null,
    })
  })

  it('still answers when Zoom will not list webinars', async () => {
    mockList.mockRejectedValue(new ZoomError('permanent', 400, 4711))
    expect(await (await GET()).json()).toMatchObject({ webinars: [], webinars_error: 'zoom_error', series: expect.any(Array) })
  })

  it('is off without Zoom settings', async () => {
    vi.stubEnv('ZOOM_CLIENT_ID', '')
    expect(await (await GET()).json()).toMatchObject({ configured: false, webinars: [] })
    expect(mockList).not.toHaveBeenCalled()
    expect((await post(valid)).status).toBe(503)
    expect(mockImport).not.toHaveBeenCalled()
  })

  it.each([
    ['series', { ...valid, series_key: 'Friday night' }],
    ['series', { ...valid, series_key: '' }],
    ['id', { ...valid, zoom_id: '12/../34' }],
    ['type', { ...valid, event_type: 'x' }],
    ['capacity', { ...valid, online_capacity: 101 }],
    ['body', null],
  ])('rejects an invalid %s', async (_label, body) => {
    expect((await post(body)).status).toBe(400)
    expect(mockImport).not.toHaveBeenCalled()
  })

  it('links, with spaces removed from the id', async () => {
    expect((await post(valid)).status).toBe(200)
    expect(mockImport).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ eventRef: '12345678901', seriesKey: 'tuesday' }),
      // 2612-DEV-976: an admin's import may set the Zoom registration settings.
      { fixSettings: true },
    )
    // 2612-DEV-917: it leaves Needs attention straight away.
    expect(mockMarkImported).toHaveBeenCalledWith(expect.anything(), '12345678901')
  })

  it('still links when marking the discovery imported fails', async () => {
    mockMarkImported.mockRejectedValueOnce(new Error('db down'))
    expect((await post(valid)).status).toBe(200)
  })

  it('links a one-off with no series, and a new series key', async () => {
    expect((await post({ ...valid, series_key: null })).status).toBe(200)
    expect(mockImport).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ seriesKey: null }), { fixSettings: true })
    expect((await post({ ...valid, series_key: 'thursday-2' })).status).toBe(200)
    expect(mockImport).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ seriesKey: 'thursday-2' }), { fixSettings: true })
  })

  it('reports a refused webinar', async () => {
    mockImport.mockResolvedValue({ ok: false, code: 'wrong_settings' })
    const res = await post(valid)
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'wrong_settings' })
    expect(mockMarkImported).not.toHaveBeenCalled()
  })

  it.each([[403, 'not_allowed'], [404, 'not_found'], [500, 'zoom_error']])('maps Zoom %i to %s', async (status, code) => {
    mockImport.mockRejectedValue(new ZoomError('permanent', status))
    expect(await (await post(valid)).json()).toMatchObject({ code })
  })
})
