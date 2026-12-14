import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRegistrant, deleteRegistrant, getWebinar, listParticipantReport, listPastInstances, listUpcomingWebinars, resetTokenCache, ZoomError } from './client'
import { createZoomPort, splitName } from './port'
import { importAllSeries, importSeries, isoWeek } from './sessions'

type Client = Parameters<typeof createZoomPort>[0]
const EVENT = '12345678901'
const json = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status })
const token = (expires_in = 3600) => json(200, { access_token: 'tok', expires_in })
const person = { email: 'ann@example.com', first_name: 'Ann', last_name: 'Lee' }
const registrant = { registrant_id: 'r1', join_url: 'https://zoom.us/w/1?tk=x' }

const mockFetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
const apiCalls = () => mockFetch.mock.calls.filter(([url]) => !url.includes('/oauth/token'))
const tokenCalls = () => mockFetch.mock.calls.filter(([url]) => url.includes('/oauth/token'))

/** Queue API answers; the token endpoint always succeeds. */
function answer(...responses: (() => Response)[]) {
  mockFetch.mockImplementation(async (url) => {
    if (url.includes('/oauth/token')) return token()
    const next = responses.shift()
    if (next === undefined) throw new Error('unexpected call')
    return next()
  })
}

beforeEach(() => {
  resetTokenCache()
  mockFetch.mockReset()
  vi.stubGlobal('fetch', mockFetch)
  vi.stubEnv('VERCEL_ENV', 'preview')
  vi.stubEnv('ZOOM_ACCOUNT_ID', 'acc')
  vi.stubEnv('ZOOM_CLIENT_ID', 'id')
  vi.stubEnv('ZOOM_CLIENT_SECRET', 'sec')
  vi.stubEnv('ZOOM_ALLOWED_EVENT_IDS', '999999999, 123 4567 8901')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('token', () => {
  it('is reused until under a minute remains', async () => {
    vi.useFakeTimers()
    answer(() => json(201, registrant), () => json(201, registrant), () => json(201, registrant))
    await createRegistrant(EVENT, 's1', person)
    vi.advanceTimersByTime(3_500_000)
    await createRegistrant(EVENT, 's1', person)
    expect(tokenCalls()).toHaveLength(1)
    vi.advanceTimersByTime(50_000)
    await createRegistrant(EVENT, 's1', person)
    expect(tokenCalls()).toHaveLength(2)
  })

  it('is requested again once on 401, then gives up', async () => {
    answer(() => json(401), () => json(201, registrant))
    await createRegistrant(EVENT, 's1', person)
    expect(tokenCalls()).toHaveLength(2)

    answer(() => json(401), () => json(401))
    await expect(createRegistrant(EVENT, 's1', person)).rejects.toMatchObject({ kind: 'permanent', status: 401 })
  })
})

describe('errors', () => {
  it.each([
    [500, {}, 'retryable'],
    [429, { message: 'Too many requests' }, 'retryable'],
    [429, { code: 429, message: 'You have exceeded the daily rate limit (3)' }, 'permanent'],
    [400, { code: 300 }, 'permanent'],
    [404, {}, 'permanent'],
  ])('%i %j is %s', async (status, body, kind) => {
    answer(() => json(status, body))
    await expect(createRegistrant(EVENT, 's1', person)).rejects.toMatchObject({ kind, status })
  })

  it('treats a network failure as retryable', async () => {
    mockFetch.mockRejectedValue(new Error('down'))
    await expect(createRegistrant(EVENT, 's1', person)).rejects.toMatchObject({ kind: 'retryable' })
  })

  it('rejects an answer without a join link', async () => {
    answer(() => json(201, { registrant_id: 'r1' }))
    await expect(createRegistrant(EVENT, 's1', person)).rejects.toBeInstanceOf(ZoomError)
  })

  it('does not put the response text in the error', async () => {
    answer(() => json(400, { code: 300, message: 'ann@example.com is invalid' }))
    const error = await createRegistrant(EVENT, 's1', person).catch((e: Error) => e)
    expect(String(error)).not.toContain('ann@')
  })
})

describe('allowlist', () => {
  it.each([
    ['register', () => createRegistrant('55555555555', 's1', person)],
    ['cancel', () => deleteRegistrant('55555555555', 's1', 'r1')],
    ['linking', () => getWebinar('55555555555')],
  ])('refuses %s of an unlisted event without calling Zoom', async (_label, run) => {
    await expect(run()).rejects.toMatchObject({ status: 403 })
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('refuses everything when unset', async () => {
    vi.stubEnv('ZOOM_ALLOWED_EVENT_IDS', '')
    await expect(getWebinar(EVENT)).rejects.toMatchObject({ status: 403 })
  })

  it('does not apply in production', async () => {
    vi.stubEnv('VERCEL_ENV', 'production')
    answer(() => json(201, registrant))
    await createRegistrant('55555555555', 's1', person)
    expect(apiCalls()).toHaveLength(1)
  })
})

describe('splitName', () => {
  it.each([
    ['Ann Lee', 'Ann', 'Lee'],
    [' Ann  Maria Lee ', 'Ann Maria', 'Lee'],
    ['Ann', 'Ann', '-'],
  ])('%s', (name, first_name, last_name) => expect(splitName(name)).toEqual({ first_name, last_name }))
})

describe('port', () => {
  const client = (row: unknown) =>
    ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }) }) }) as unknown as Client
  const linked = { zoom_event_ref: EVENT, zoom_session_ref: 's1' }

  it('creates, then approves', async () => {
    answer(() => json(201, registrant), () => new Response(null, { status: 204 }))
    const result = await createZoomPort(client(linked)).register({ eventId: 'e', admissionId: 'a', name: 'Ann Lee', email: 'ann@example.com' })
    expect(result).toEqual({ ref: 'r1', joinLink: registrant.join_url })
    const [create, approve] = apiCalls()
    expect(create[0]).toContain(`/webinars/${EVENT}/registrants?occurrence_ids=s1`)
    expect(approve[0]).toContain('/registrants/status?occurrence_id=s1')
    expect(JSON.parse(String(approve[1].body))).toMatchObject({ action: 'approve', registrants: [{ id: 'r1' }] })
  })

  it('fails when approval fails, so no pending link is stored', async () => {
    answer(() => json(201, registrant), () => json(500))
    await expect(
      createZoomPort(client(linked)).register({ eventId: 'e', admissionId: 'a', name: 'Ann Lee', email: 'ann@example.com' }),
    ).rejects.toMatchObject({ kind: 'retryable' })
  })

  // Zoom answers 400 / 3000 (recorded 2026-11-25); 404 is what its API would suggest.
  it.each([
    [400, { code: 3000, message: 'Registrant r1 was not found.' }],
    [404, {}],
  ])('cancels with DELETE, and an already gone registration (%i) is fine', async (status, body) => {
    answer(() => json(status, body))
    await createZoomPort(client(linked)).cancel({ eventId: 'e', ref: 'r1' })
    expect(apiCalls()[0][1].method).toBe('DELETE')
    expect(apiCalls()[0][0]).toContain('/registrants/r1?occurrence_id=s1')
  })

  it.each([
    [400, { code: 300 }],
    [400, {}],
    [403, { code: 3000 }],
    [429, { code: 3000 }],
    [500, { code: 3000 }],
  ])('does not take another failed cancel (%i %j) for gone', async (status, body) => {
    answer(() => json(status, body))
    await expect(createZoomPort(client(linked)).cancel({ eventId: 'e', ref: 'r1' })).rejects.toMatchObject({ status })
  })

  it('refuses an event that is not linked', async () => {
    await expect(
      createZoomPort(client({ zoom_event_ref: null, zoom_session_ref: null })).cancel({ eventId: 'e', ref: 'r1' }),
    ).rejects.toMatchObject({ kind: 'permanent' })
    expect(mockFetch).not.toHaveBeenCalled()
  })
})

// ── Sessions ────────────────────────────────────────────────────────────────

type Row = Record<string, unknown> & { id: string }
/** In-memory calendar_events, profiles and member_notifications. */
function fakeDb(tables: Record<string, Row[]>) {
  let n = 0
  const from = (name: string) => {
    const rows = (tables[name] ??= [])
    const filters: ((r: Row) => boolean)[] = []
    let patch: Record<string, unknown> | null = null
    const query = {
      select: () => query,
      order: () => query,
      limit: () => query,
      eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), query),
      not: (c: string, _op: string, v: unknown) => (filters.push((r) => r[c] !== v), query),
      is: (c: string, v: unknown) => (filters.push((r) => (r[c] ?? null) === v), query),
      in: (c: string, list: unknown[]) => (filters.push((r) => list.includes(r[c])), query),
      update: (p: Record<string, unknown>) => ((patch = p), query),
      insert: async (input: Record<string, unknown> | Record<string, unknown>[]) => {
        const list = Array.isArray(input) ? input : [input]
        // ticket_products' partial unique indexes (migration 20261124000000).
        const clash = (r: Record<string, unknown>) =>
          name === 'ticket_products' &&
          rows.some((x) => x.kind === r.kind && ((r.event_id != null && x.event_id === r.event_id) || (r.series_key != null && x.series_key === r.series_key)))
        if (list.some(clash)) return { error: { code: '23505', message: 'duplicate key' } }
        rows.push(...list.map((r) => ({ ...r, id: `${name}${n++}` })))
        return { error: null }
      },
      upsert: async (list: Record<string, unknown>[], opts: { onConflict: string }) => {
        // 2612-DEV-982: ON CONFLICT cannot name a partial unique index, as on the real database.
        if (name === 'ticket_products') return { error: { code: '42P10', message: 'no unique or exclusion constraint matching the ON CONFLICT specification' } }
        const key = opts.onConflict.split(',')
        for (const r of list) {
          if (!rows.some((x) => key.every((k) => x[k] === r[k]))) {
            rows.push({ tickets_cancelled_at: null, ...r, id: `${name}${n++}` })
          }
        }
        return { error: null }
      },
      then: (resolve: (v: unknown) => void) => {
        const hit = rows.filter((r) => filters.every((f) => f(r)))
        if (patch !== null) for (const r of hit) Object.assign(r, patch)
        resolve({ data: hit.map((r) => ({ ...r })), error: null })
      },
    }
    return query
  }
  return { from } as unknown as Client
}

const DAY = 86_400_000
const at = (days: number) => new Date(Math.floor(Date.now() / 1000) * 1000 + days * DAY).toISOString()
const occurrence = (id: string, days: number, status = 'available') => ({ occurrence_id: id, start_time: at(days), duration: 90, status })
const webinar = (over: object = {}) => ({
  topic: 'Tuesday',
  type: 9,
  settings: { registration_type: 2, approval_type: 1 },
  occurrences: [occurrence('a', 1), occurrence('b', 8), occurrence('c', 15), occurrence('gone', 22, 'deleted')],
  ...over,
})
const config = { eventRef: EVENT, seriesKey: 'tuesday', eventType: 'hybrid' as const, inPersonCapacity: 60, onlineCapacity: 100 }

describe('importSeries', () => {
  it('imports available sessions once, with no public link', async () => {
    const tables: Record<string, Row[]> = {}
    const db = fakeDb(tables)
    answer(() => json(200, webinar()), () => json(200, webinar()))
    expect(await importSeries(db, config)).toMatchObject({ ok: true, created: 3, future: 3, vanished: [] })
    expect(await importSeries(db, config)).toMatchObject({ ok: true, created: 0, updated: 0 })
    expect(tables.calendar_events).toHaveLength(3)
    expect(tables.calendar_events[0]).toMatchObject({
      source: 'zoom', series_key: 'tuesday', in_person_capacity: 60, online_capacity: 100, allow_guest_registration: false,
    })
    expect(tables.calendar_events[0].meeting_url ?? null).toBeNull()
    expect(apiCalls().every(([, init]) => init.method === 'GET')).toBe(true)
  })

  it('moves a moved session, and lists a vanished one without deleting it', async () => {
    const tables: Record<string, Row[]> = {}
    const db = fakeDb(tables)
    const moved = occurrence('a', 2)
    answer(() => json(200, webinar()), () => json(200, webinar({ occurrences: [moved, occurrence('b', 8)] })))
    await importSeries(db, config)
    const result = await importSeries(db, config)
    expect(result).toMatchObject({ ok: true, created: 0, updated: 1 })
    expect(result.ok && result.vanished).toHaveLength(1)
    expect(tables.calendar_events).toHaveLength(3)
    expect(tables.calendar_events.find((r) => r.zoom_session_ref === 'a')?.start_time).toBe(moved.start_time)
  })

  it.each([
    ['not_recurring', webinar({ type: 6 })],
    ['wrong_settings', webinar({ settings: { registration_type: 1, approval_type: 1 } })],
    ['wrong_settings', webinar({ settings: { registration_type: 2, approval_type: 0 } })],
    ['wrong_settings', webinar({ settings: {} })],
  ])('refuses with %s', async (code, body) => {
    const tables: Record<string, Row[]> = {}
    answer(() => json(200, body))
    expect(await importSeries(fakeDb(tables), config)).toEqual({ ok: false, code })
    expect(tables.calendar_events ?? []).toHaveLength(0)
  })

  it('refuses a recurring webinar without a series', async () => {
    answer(() => json(200, webinar()))
    expect(await importSeries(fakeDb({}), { ...config, seriesKey: null })).toEqual({ ok: false, code: 'needs_series' })
  })

  it('copies the agenda, and keeps title and description in step with Zoom', async () => {
    const tables: Record<string, Row[]> = {}
    const db = fakeDb(tables)
    answer(
      () => json(200, webinar({ agenda: '  Topic of the night  ' })),
      () => json(200, webinar({ topic: 'Tuesday training', agenda: '' })),
    )
    await importSeries(db, config)
    expect(tables.calendar_events[0]).toMatchObject({ title: 'Tuesday', description: 'Topic of the night' })
    expect(await importSeries(db, config)).toMatchObject({ updated: 3 })
    expect(tables.calendar_events.every((r) => r.title === 'Tuesday training' && r.description === null)).toBe(true)
  })

  it('prices a new series at 5 € once, and leaves an existing series alone', async () => {
    const tables: Record<string, Row[]> = {}
    const db = fakeDb(tables)
    answer(() => json(200, webinar()), () => json(200, webinar()))
    await importSeries(db, config)
    await importSeries(db, config)
    expect(tables.ticket_products).toEqual([
      expect.objectContaining({ kind: 'single', series_key: 'tuesday', price_cents: 500, entries: 1, validity_days: 60 }),
    ])

    const priced: Record<string, Row[]> = { ticket_products: [{ id: 'free', kind: 'free_registration', series_key: 'monday' }] }
    answer(() => json(200, webinar()))
    await importSeries(fakeDb(priced), { ...config, seriesKey: 'monday' })
    expect(priced.ticket_products).toHaveLength(1)
  })

  it('switches off a paid product left on a session of a free series (2612-DEV-1025)', async () => {
    const tables: Record<string, Row[]> = { ticket_products: [{ id: 'free', kind: 'free_registration', series_key: 'monday', active: true }] }
    const db = fakeDb(tables)
    answer(() => json(200, webinar()), () => json(200, webinar()))
    await importSeries(db, { ...config, seriesKey: 'monday' })
    const session = tables.calendar_events[0].id
    tables.ticket_products.push(
      { id: 'stray', kind: 'single', event_id: session, series_key: null, active: true },
      { id: 'eventFree', kind: 'free_registration', event_id: session, series_key: null, active: true },
    )
    await importSeries(db, { ...config, seriesKey: 'monday' })
    expect(tables.ticket_products.find((p) => p.id === 'stray')).toMatchObject({ active: false })
    expect(tables.ticket_products.find((p) => p.id === 'eventFree')).toMatchObject({ active: true })
  })

  it('leaves session prices alone on a series that sells', async () => {
    const tables: Record<string, Row[]> = {}
    const db = fakeDb(tables)
    answer(() => json(200, webinar()), () => json(200, webinar()))
    await importSeries(db, config)
    tables.ticket_products.push({ id: 'own', kind: 'single', event_id: tables.calendar_events[0].id, series_key: null, active: true })
    await importSeries(db, config)
    expect(tables.ticket_products.find((p) => p.id === 'own')).toMatchObject({ active: true })
  })

  it('refuses to relink the webinar under another series', async () => {
    const db = fakeDb({})
    answer(() => json(200, webinar()), () => json(200, webinar()))
    await importSeries(db, config)
    expect(await importSeries(db, { ...config, seriesKey: 'monday' })).toEqual({ ok: false, code: 'other_series' })
  })
})

// 2611-DEV-859: one-off webinars.
describe('importSeries with fixSettings (2612-DEV-976)', () => {
  const noContent = () => new Response(null, { status: 204 })
  const count = (n: number) => () => json(200, { total_records: n })

  it('sets manual approval in Zoom, reads the webinar again, then imports', async () => {
    const tables: Record<string, Row[]> = {}
    answer(() => json(200, webinar({ settings: { registration_type: 2, approval_type: 0 } })), noContent, () => json(200, webinar()))
    expect(await importSeries(fakeDb(tables), config, { fixSettings: true })).toMatchObject({ ok: true, created: 3 })
    const patch = apiCalls().find(([, init]) => init.method === 'PATCH')
    expect(patch?.[0]).toContain(`/webinars/${EVENT}`)
    expect(JSON.parse(String(patch?.[1].body))).toEqual({ settings: { approval_type: 1 } })
  })

  it('switches to registration per session only when nobody has registered', async () => {
    answer(() => json(200, webinar({ settings: { registration_type: 1, approval_type: 0 } })), count(0), count(0), noContent, () => json(200, webinar()))
    expect(await importSeries(fakeDb({}), config, { fixSettings: true })).toMatchObject({ ok: true })
    const patch = apiCalls().find(([, init]) => init.method === 'PATCH')
    expect(JSON.parse(String(patch?.[1].body))).toEqual({ settings: { registration_type: 2, approval_type: 1 } })
  })

  it('links a webinar made with no registration, without asking Zoom for registrants (2612-DEV-1044)', async () => {
    answer(() => json(200, webinar({ settings: { registration_type: 1, approval_type: 2 } })), noContent, () => json(200, webinar()))
    expect(await importSeries(fakeDb({}), config, { fixSettings: true })).toMatchObject({ ok: true, created: 3 })
    expect(apiCalls().some(([url]) => String(url).includes('/registrants'))).toBe(false)
    const patch = apiCalls().find(([, init]) => init.method === 'PATCH')
    expect(JSON.parse(String(patch?.[1].body))).toEqual({ settings: { registration_type: 2, approval_type: 1 } })
  })

  it('refuses, writing nothing, when that switch would drop registrations', async () => {
    const tables: Record<string, Row[]> = {}
    answer(() => json(200, webinar({ settings: { registration_type: 1, approval_type: 1 } })), count(0), count(3))
    expect(await importSeries(fakeDb(tables), config, { fixSettings: true })).toEqual({ ok: false, code: 'has_registrants' })
    expect(apiCalls().some(([, init]) => init.method === 'PATCH')).toBe(false)
    expect(tables.calendar_events ?? []).toHaveLength(0)
  })

  it('still refuses when Zoom kept the old settings', async () => {
    const stale = webinar({ settings: { registration_type: 2, approval_type: 0 } })
    answer(() => json(200, stale), noContent, () => json(200, stale))
    expect(await importSeries(fakeDb({}), config, { fixSettings: true })).toEqual({ ok: false, code: 'wrong_settings' })
  })

  it('writes nothing for a webinar with no fixed times', async () => {
    answer(() => json(200, webinar({ type: 6 })))
    expect(await importSeries(fakeDb({}), config, { fixSettings: true })).toEqual({ ok: false, code: 'not_recurring' })
    expect(apiCalls()).toHaveLength(1)
  })

  it('writes nothing to Zoom without fixSettings', async () => {
    answer(() => json(200, webinar({ settings: { registration_type: 2, approval_type: 0 } })))
    expect(await importSeries(fakeDb({}), config)).toEqual({ ok: false, code: 'wrong_settings' })
    expect(apiCalls()).toHaveLength(1)
  })
})

describe('importSeries with a one-off webinar', () => {
  const oneOff = (over: object = {}) => ({
    topic: 'Leadership night',
    type: 5,
    agenda: 'Guest speaker',
    start_time: at(10),
    duration: 120,
    settings: { approval_type: 1 },
    ...over,
  })

  it('imports its one session under no series, priced at 5 € for that event', async () => {
    const tables: Record<string, Row[]> = {}
    const db = fakeDb(tables)
    // One fixture for both answers: built twice, a second boundary between them changed start_time.
    const same = oneOff()
    answer(() => json(200, same), () => json(200, same))
    expect(await importSeries(db, config)).toMatchObject({ ok: true, recurring: false, created: 1, future: 1 })
    expect(await importSeries(db, config)).toMatchObject({ created: 0, updated: 0 })
    expect(tables.calendar_events).toHaveLength(1)
    const [event] = tables.calendar_events
    expect(event).toMatchObject({
      title: 'Leadership night', description: 'Guest speaker', series_key: null, zoom_event_ref: EVENT, zoom_session_ref: EVENT,
    })
    expect(Date.parse(String(event.end_time)) - Date.parse(String(event.start_time))).toBe(120 * 60_000)
    expect(tables.ticket_products).toEqual([expect.objectContaining({ kind: 'single', event_id: event.id, price_cents: 500, entries: 1 })])
  })

  it('keeps a price an admin changed', async () => {
    const tables: Record<string, Row[]> = {}
    const db = fakeDb(tables)
    answer(() => json(200, oneOff()), () => json(200, oneOff()))
    await importSeries(db, config)
    tables.ticket_products[0].active = false
    await importSeries(db, config)
    expect(tables.ticket_products).toHaveLength(1)
  })

  it('needs manual approval', async () => {
    answer(() => json(200, oneOff({ settings: { approval_type: 0 } })))
    expect(await importSeries(fakeDb({}), config)).toEqual({ ok: false, code: 'wrong_settings' })
  })

  it('sends no occurrence id to Zoom for it', async () => {
    answer(() => json(201, registrant), () => new Response(null, { status: 204 }), () => new Response(null, { status: 204 }))
    await createRegistrant(EVENT, EVENT, person)
    await deleteRegistrant(EVENT, EVENT, 'r1')
    const [create, remove] = apiCalls().map(([url]) => url)
    expect(create).toMatch(new RegExp(`/webinars/${EVENT}/registrants$`))
    expect(remove).toMatch(/\/registrants\/r1$/)
  })

  it('is re-imported daily until a day after it ends, and never warned about as running low', async () => {
    const tables: Record<string, Row[]> = { profiles: [{ id: 'p1', role: 'admin' }] }
    const db = fakeDb(tables)
    answer(() => json(200, oneOff()), () => json(200, oneOff()))
    await importSeries(db, config)
    expect(await importAllSeries(db)).toEqual({ series: 1, problems: 0 })
    tables.calendar_events[0].end_time = at(-2)
    expect(await importAllSeries(db)).toEqual({ series: 0, problems: 0 })
  })

  it('stays out of the daily re-read once past, even when added to a series', async () => {
    const tables: Record<string, Row[]> = { profiles: [{ id: 'p1', role: 'admin' }] }
    const db = fakeDb(tables)
    answer(() => json(200, oneOff()), () => json(200, oneOff()))
    await importSeries(db, config)
    Object.assign(tables.calendar_events[0], { series_key: 'monday', end_time: at(-2) })
    expect(await importAllSeries(db)).toEqual({ series: 0, problems: 0 })
    expect(tables.member_notifications ?? []).toHaveLength(0)
  })

  it('a recurring series is still re-read after its last session', async () => {
    const tables: Record<string, Row[]> = { profiles: [{ id: 'p1', role: 'admin' }] }
    const db = fakeDb(tables)
    answer(() => json(200, webinar()), () => json(200, webinar()))
    await importSeries(db, { ...config, seriesKey: 'monday' })
    for (const row of tables.calendar_events) row.end_time = at(-2)
    expect(await importAllSeries(db)).toMatchObject({ series: 1 })
  })
})

describe('listUpcomingWebinars', () => {
  it('lists upcoming webinars, only allow-listed ones outside production', async () => {
    const list = { webinars: [{ id: 12345678901, topic: 'A', type: 9 }, { id: 55555555555, topic: 'B', type: 5, start_time: at(3) }] }
    answer(() => json(200, list))
    expect(await listUpcomingWebinars()).toEqual([{ id: EVENT, topic: 'A', type: 9 }])
    expect(apiCalls()[0][0]).toContain('/users/me/webinars?type=upcoming')

    vi.stubEnv('VERCEL_ENV', 'production')
    answer(() => json(200, list))
    expect(await listUpcomingWebinars()).toHaveLength(2)
  })
})

// 2611-DEV-851: Zoom also writes each session into Google Calendar.
describe('importSeries with the Google Calendar copy', () => {
  const googleRow = (id: string, over: Record<string, unknown> = {}): Row => ({
    id, source: 'google', title: 'Tuesday', start_time: occurrence('a', 1).start_time, meeting_url: null,
    description: null, location: null, zoom_event_ref: null, cancelled_at: null, access_roles: ['member'], ...over,
  })

  it('takes over the matching Google event instead of adding a second one', async () => {
    const tables: Record<string, Row[]> = { calendar_events: [googleRow('g1')] }
    answer(() => json(200, webinar()))
    expect(await importSeries(fakeDb(tables), config)).toMatchObject({ ok: true, created: 2, merged: 1 })
    expect(tables.calendar_events).toHaveLength(3)
    expect(tables.calendar_events.find((r) => r.id === 'g1')).toMatchObject({
      source: 'zoom', zoom_session_ref: 'a', series_key: 'tuesday', allow_guest_registration: false, access_roles: ['member'],
    })
  })

  it('matches by the webinar id in the link when the titles differ', async () => {
    const tables: Record<string, Row[]> = {
      calendar_events: [googleRow('g1', { title: 'Обучение', meeting_url: `https://zoom.us/j/${EVENT}` })],
    }
    answer(() => json(200, webinar()))
    expect(await importSeries(fakeDb(tables), config)).toMatchObject({ merged: 1 })
  })

  it.each([
    ['two equal candidates', [googleRow('g1'), googleRow('g2')]],
    ['a cancelled Google event', [googleRow('g1', { cancelled_at: at(0) })]],
    ['another title and no id', [googleRow('g1', { title: 'Other' })]],
  ])('adds its own event next to %s', async (_label, rows) => {
    const tables: Record<string, Row[]> = { calendar_events: [...rows] }
    answer(() => json(200, webinar()))
    expect(await importSeries(fakeDb(tables), config)).toMatchObject({ created: 3, merged: 0 })
    expect(tables.calendar_events.filter((r) => r.source === 'google')).toHaveLength(rows.length)
  })
})

describe('importAllSeries', () => {
  it('copies the series settings onto new sessions and stays quiet', async () => {
    const tables: Record<string, Row[]> = { profiles: [{ id: 'p1', role: 'admin' }] }
    const db = fakeDb(tables)
    const more = [...webinar().occurrences, occurrence('d', 29)]
    answer(() => json(200, webinar()), () => json(200, webinar({ occurrences: more })))
    await importSeries(db, config)
    expect(await importAllSeries(db)).toEqual({ series: 1, problems: 0 })
    expect(tables.calendar_events.find((r) => r.zoom_session_ref === 'd')).toMatchObject({ in_person_capacity: 60 })
    expect(tables.member_notifications ?? []).toHaveLength(0)
  })

  it('tells every admin, and only admins, when few sessions remain or the import fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const tables: Record<string, Row[]> = {
      profiles: [{ id: 'p1', role: 'admin' }, { id: 'p2', role: 'admin' }, { id: 'p3', role: 'core' }],
    }
    const db = fakeDb(tables)
    const short = webinar({ occurrences: [occurrence('a', 1)] })
    answer(() => json(200, short), () => json(200, short), () => json(500))
    await importSeries(db, config)
    expect(await importAllSeries(db)).toMatchObject({ problems: 1 })
    expect(tables.member_notifications.map((r) => r.profile_id)).toEqual(['p1', 'p2'])
    expect(await importAllSeries(db)).toMatchObject({ problems: 1 })
  })
})

describe('isoWeek', () => {
  it.each([
    ['2026-01-01T12:00:00Z', 1],
    ['2026-12-31T12:00:00Z', 53],
    ['2027-01-03T12:00:00Z', 53],
    // Sunday 22:30 UTC is already Monday in Sofia.
    ['2026-11-22T22:30:00Z', 48],
  ])('%s is week %i', (iso, week) => expect(isoWeek(iso)).toBe(week))
})

describe('after a session (2611-DEV-890)', () => {
  it('lists past instances of an allow-listed webinar only', async () => {
    answer(() => json(200, { webinars: [{ uuid: 'u1==', start_time: '2026-12-01T17:00:00Z' }] }))
    expect(await listPastInstances(EVENT)).toEqual([{ uuid: 'u1==', start_time: '2026-12-01T17:00:00Z' }])
    expect(apiCalls()[0][0]).toBe(`https://api.zoom.us/v2/past_webinars/${EVENT}/instances`)
    await expect(listPastInstances('55555555555')).rejects.toMatchObject({ status: 403 })
  })

  it('reads every page of the report, encoding the UUID twice when Zoom needs it', async () => {
    answer(
      () => json(200, { participants: [{ registrant_id: 'r1', duration: 60 }], next_page_token: 'p2' }),
      () => json(200, { participants: [{ user_email: 'a@example.com', duration: 30 }], next_page_token: '' }),
    )
    expect(await listParticipantReport(EVENT, '/ab//c==')).toEqual([
      { registrant_id: 'r1', duration: 60 },
      { user_email: 'a@example.com', duration: 30 },
    ])
    const [first, second] = apiCalls().map(([url]) => url)
    expect(first).toContain('/report/webinars/%252Fab%252F%252Fc%253D%253D/participants?page_size=300')
    expect(second).toContain('next_page_token=p2')
    // 2612-DEV-1047: without it Zoom leaves the registrant out and only the email matches.
    expect(first).toContain('include_fields=registrant_id')
  })

  it('says a missing report scope is permanent', async () => {
    answer(() => json(400, { code: 4711, message: 'Invalid access token, does not contain scopes' }))
    await expect(listParticipantReport(EVENT, 'u1')).rejects.toMatchObject({ kind: 'permanent', status: 400 })
  })
})
