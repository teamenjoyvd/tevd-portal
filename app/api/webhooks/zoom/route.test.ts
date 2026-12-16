import { createHmac } from 'crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Admission = {
  id: string; event_id: string; zoom_ref: string | null; attendee_email: string | null; mode: string; status: string
  attended_online_at: string | null; zoom_left_at: string | null; share_link_id: string; pass_id: string; attendee_name: string
}
type Event = { id: string; zoom_event_ref: string; start_time: string }
type Tables = { calendar_events: Event[]; ticket_admissions: Admission[] }
let tables: Tables
let row: Admission
let failWrites = false
const writes = vi.fn()
const arrivals = vi.fn()
const afters: (() => unknown)[] = []
vi.mock('next/server', () => ({ after: (f: () => unknown) => afters.push(f) }))
const changes = vi.fn()
vi.mock('@/lib/server/zoom/webinar-events', () => ({ onWebinarChange: (_db: unknown, id: string, change: string) => changes(id, change) }))
vi.mock('@/lib/server/tickets/sharer', () => ({ notifyArrived: (_db: unknown, rows: unknown, via: unknown) => arrivals(rows, via) }))

// A small in-memory PostgREST: the filters the presence code uses, over two tables.
type AnyRow = Record<string, unknown>
function table(name: keyof Tables) {
  const filters: ((r: AnyRow) => boolean)[] = []
  let patch: AnyRow | null = null
  let columns: string[] | null = null
  const query = {
    select: (cols: string) => ((columns = cols.split(',').map((c) => c.trim())), query),
    update: (p: AnyRow) => ((patch = p), query),
    eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), query),
    is: (c: string, v: unknown) => (filters.push((r) => r[c] === v), query),
    in: (c: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[c])), query),
    lte: (c: string, v: string) => (filters.push((r) => r[c] !== null && String(r[c]) <= v), query),
    gte: (c: string, v: string) => (filters.push((r) => r[c] !== null && String(r[c]) >= v), query),
    then: (resolve: (v: unknown) => void) => {
      if (patch !== null && failWrites) return resolve({ data: null, error: { message: 'down' } })
      const hit = (tables[name] as unknown as AnyRow[]).filter((r) => filters.every((f) => f(r)))
      if (patch !== null && hit.length > 0) {
        writes(patch)
        for (const r of hit) Object.assign(r, patch)
      }
      const pick = (r: AnyRow) => (columns === null ? r : Object.fromEntries(columns.map((c) => [c, r[c]])))
      resolve({ data: hit.map(pick), error: null })
    },
  }
  return query
}
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({ from: (name: keyof Tables) => table(name) }) }))

const { POST } = await import('./route')
const SECRET = 'whsec'
const now = () => Math.floor(Date.now() / 1000)

function send(body: unknown, { timestamp = String(now()), secret = SECRET } = {}) {
  const raw = JSON.stringify(body)
  const signature = `v0=${createHmac('sha256', secret).update(`v0:${timestamp}:${raw}`).digest('hex')}`
  return POST(
    new Request('http://localhost/api/webhooks/zoom', {
      method: 'POST',
      body: raw,
      headers: { 'x-zm-request-timestamp': timestamp, 'x-zm-signature': signature },
    }),
  )
}
const WEBINAR = '63179056818'
const admission = (fields: Partial<Admission>): Admission => ({
  id: 'a', event_id: 'mon1', zoom_ref: null, attendee_email: null, mode: 'online', status: 'active',
  attended_online_at: null, zoom_left_at: null, share_link_id: 'link-1', pass_id: 'pass-1', attendee_name: 'Ann', ...fields,
})
const participant = (event: string, fields: object) => ({ event, payload: { object: { participant: { registrant_id: 'r1', ...fields } } } })
const joined = (join_time: string) => participant('webinar.participant_joined', { join_time })
const left = (leave_time: string) => participant('webinar.participant_left', { leave_time })

beforeEach(() => {
  arrivals.mockReset()
  afters.length = 0
  vi.stubEnv('ZOOM_WEBHOOK_SECRET_TOKEN', SECRET)
  row = admission({ id: 'a1', event_id: 'mon1', zoom_ref: 'r1' })
  tables = {
    calendar_events: [
      { id: 'mon1', zoom_event_ref: WEBINAR, start_time: '2026-11-24T18:00:00.000Z' },
      { id: 'mon2', zoom_event_ref: WEBINAR, start_time: '2026-12-01T18:00:00.000Z' },
    ],
    ticket_admissions: [row],
  }
  failWrites = false
  writes.mockReset()
})
afterEach(() => vi.unstubAllEnvs())

describe('POST /api/webhooks/zoom', () => {
  it('answers URL validation', async () => {
    const res = await send({ event: 'endpoint.url_validation', payload: { plainToken: 'abc' } })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ plainToken: 'abc', encryptedToken: createHmac('sha256', SECRET).update('abc').digest('hex') })
  })

  it.each([
    ['a wrong signature', { secret: 'other' }],
    ['an old timestamp', { timestamp: String(now() - 301) }],
    ['a future timestamp', { timestamp: String(now() + 310) }],
    ['a bad timestamp', { timestamp: 'x' }],
  ])('rejects %s', async (_label, options) => {
    expect((await send(joined('2026-11-24T18:00:00Z'), options)).status).toBe(401)
    expect(writes).not.toHaveBeenCalled()
  })

  it('does nothing without a secret', async () => {
    vi.stubEnv('ZOOM_WEBHOOK_SECRET_TOKEN', '')
    expect((await send(joined('2026-11-24T18:00:00Z'), { secret: '' + 'x' })).status).toBe(503)
  })

  it('records the first join; a redelivery changes nothing', async () => {
    await send(joined('2026-11-24T18:00:00Z'))
    await send(joined('2026-11-24T18:00:00Z'))
    expect(row.attended_online_at).toBe('2026-11-24T18:00:00.000Z')
    expect(writes).toHaveBeenCalledTimes(1)
  })

  it('tells the sharer on the first join only (2611-DEV-893)', async () => {
    await send(joined('2026-11-24T18:00:00Z'))
    await send(left('2026-11-24T18:10:00Z'))
    await send(joined('2026-11-24T18:11:00Z'))
    for (const f of afters.splice(0)) await f()
    expect(arrivals).toHaveBeenCalledTimes(1)
    expect(arrivals).toHaveBeenCalledWith([{ share_link_id: 'link-1', pass_id: 'pass-1', attendee_name: 'Ann' }], 'online')
  })

  it('records leaving, and coming back clears it', async () => {
    await send(joined('2026-11-24T18:00:00Z'))
    await send(left('2026-11-24T18:10:00Z'))
    expect(row.zoom_left_at).toBe('2026-11-24T18:10:00.000Z')
    // A late redelivery of the first join must not cancel the departure.
    await send(joined('2026-11-24T18:00:00Z'))
    expect(row.zoom_left_at).not.toBeNull()
    await send(joined('2026-11-24T18:11:00Z'))
    expect(row.zoom_left_at).toBeNull()
    expect(row.attended_online_at).toBe('2026-11-24T18:00:00.000Z')
  })

  it('ignores unknown events, other people and missing ids', async () => {
    expect((await send({ event: 'webinar.ended', payload: {} })).status).toBe(200)
    expect((await send(participant('webinar.participant_joined', { registrant_id: 'r2', join_time: '2026-11-24T18:00:00Z' }))).status).toBe(200)
    expect((await send(participant('webinar.participant_joined', { registrant_id: '' }))).status).toBe(200)
    expect(writes).not.toHaveBeenCalled()
  })

  it('asks Zoom to retry when the write fails', async () => {
    failWrites = true
    expect((await send(joined('2026-11-24T18:00:00Z'))).status).toBe(500)
  })
})

// 2612-DEV-1047: the webinar and the time name the Monday; registrant id, else email.
describe('presence within a Monday', () => {
  const onWebinar = (event: string, fields: object) => ({ event, payload: { object: { id: Number(WEBINAR), participant: fields } } })
  const join = (fields: object, at = '2026-11-24T17:45:00Z') => onWebinar('webinar.participant_joined', { join_time: at, ...fields })
  const leave = (fields: object, at = '2026-11-24T18:40:00Z') => onWebinar('webinar.participant_left', { leave_time: at, ...fields })

  it('stamps the registrant on this Monday only, not their place next week', async () => {
    const next = admission({ id: 'a2', event_id: 'mon2', zoom_ref: 'r1' })
    tables.ticket_admissions.push(next)
    await send(join({ registrant_id: 'r1' }))
    expect(row.attended_online_at).toBe('2026-11-24T17:45:00.000Z')
    expect(next.attended_online_at).toBeNull()
  })

  it('matches by email when Zoom sends no registrant id, ignoring case and spaces', async () => {
    row.attendee_email = 'Ann.B_x@Example.com'
    const other = admission({ id: 'a3', attendee_email: 'annb@example.com' })
    const nextWeek = admission({ id: 'a4', event_id: 'mon2', attendee_email: 'ann.b_x@example.com' })
    tables.ticket_admissions.push(other, nextWeek)
    await send(join({ email: ' ann.b_x@example.com ' }))
    expect(row.attended_online_at).toBe('2026-11-24T17:45:00.000Z')
    expect(other.attended_online_at).toBeNull()
    expect(nextWeek.attended_online_at).toBeNull()
    await send(leave({ email: 'ann.b_x@example.com' }))
    expect(row.zoom_left_at).toBe('2026-11-24T18:40:00.000Z')
  })

  it('falls back to the email when the registrant id is not one of ours', async () => {
    row.attendee_email = 'ann@example.com'
    await send(join({ registrant_id: 'someone-else', email: 'ann@example.com' }))
    expect(row.attended_online_at).not.toBeNull()
  })

  it('never matches an in-person place by email', async () => {
    row.attendee_email = 'ann@example.com'
    row.mode = 'in_person'
    await send(join({ email: 'ann@example.com' }))
    expect(writes).not.toHaveBeenCalled()
  })

  it('does nothing when no event of the webinar is near the time', async () => {
    row.attendee_email = 'ann@example.com'
    await send(join({ registrant_id: 'r1', email: 'ann@example.com' }, '2026-11-20T18:00:00Z'))
    expect(writes).not.toHaveBeenCalled()
  })

  it('logs which part matched, without the email', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    row.attendee_email = 'ann@example.com'
    await send(join({ email: 'ann@example.com' }))
    expect(info).toHaveBeenCalledWith('[zoom] presence', 'webinar.participant_joined', { webinar: true, registrant: false, email: true, by: 'email', places: 1 })
    expect(JSON.stringify(info.mock.calls)).not.toContain('ann@')
    info.mockRestore()
  })
})

// 2612-DEV-972: webinar created, updated, deleted.
describe('webinar events', () => {
  it('answers at once and handles the change afterwards', async () => {
    changes.mockReset()
    for (const [event, change] of [['webinar.created', 'created'], ['webinar.updated', 'updated'], ['webinar.deleted', 'deleted']]) {
      afters.length = 0
      const res = await send({ event, payload: { object: { id: 81234567890 } } })
      expect(res.status).toBe(200)
      expect(changes).not.toHaveBeenCalledWith('81234567890', change)
      await Promise.all(afters.map((f) => f()))
      expect(changes).toHaveBeenCalledWith('81234567890', change)
    }
  })

  it('ignores an id that is not a webinar id', async () => {
    changes.mockReset()
    afters.length = 0
    expect((await send({ event: 'webinar.updated', payload: { object: { id: 'x' } } })).status).toBe(200)
    expect(afters).toHaveLength(0)
  })

  it('refuses an unsigned webinar event', async () => {
    changes.mockReset()
    afters.length = 0
    const res = await send({ event: 'webinar.deleted', payload: { object: { id: 81234567890 } } }, { secret: 'wrong' })
    expect(res.status).toBe(401)
    expect(afters).toHaveLength(0)
  })

  it('logs a failure instead of throwing; the daily check catches up', async () => {
    changes.mockReset().mockRejectedValueOnce(new Error('zoom down'))
    afters.length = 0
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    await send({ event: 'webinar.updated', payload: { object: { id: 81234567890 } } })
    await expect(Promise.all(afters.map((f) => f()))).resolves.toBeDefined()
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })
})
