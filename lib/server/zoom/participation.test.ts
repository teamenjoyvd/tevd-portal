import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ZoomError } from './client'
import { journeyFinalize, minutesFromReport, minutesFromWebhook, pickInstance, type ParticipationZoom } from './participation'

// The real job over an in-memory PostgREST subset; Zoom is faked.

type Row = Record<string, unknown>
let tables: Record<string, Row[]>

function fakeDb() {
  return {
    from: (table: string) => {
      let rows = tables[table]
      let patch: Row | null = null
      const keep = (f: (r: Row) => boolean) => { rows = rows.filter(f); return q }
      const q = {
        select: () => q,
        update: (p: Row) => { patch = p; return q },
        eq: (k: string, v: unknown) => keep((r) => r[k] === v),
        is: (k: string, v: unknown) => keep((r) => (r[k] ?? null) === v),
        not: (k: string) => keep((r) => (r[k] ?? null) !== null),
        lt: (k: string, v: string) => keep((r) => (r[k] as string) < v),
        gt: (k: string, v: string) => keep((r) => (r[k] as string) > v),
        order: () => q,
        limit: () => q,
        then: (ok: (v: unknown) => void) => {
          if (patch !== null) for (const r of rows) Object.assign(r, patch)
          ok({ data: rows.map((r) => ({ ...r })), error: null })
        },
      }
      return q
    },
  } as never
}

const NOW = Date.parse('2026-12-01T20:00:00.000Z')
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString()

function zoom(over: Partial<ParticipationZoom> = {}): ParticipationZoom & { instances: ReturnType<typeof vi.fn>; report: ReturnType<typeof vi.fn> } {
  return {
    instances: vi.fn(async () => [{ uuid: 'inst-today', start_time: at(120) }, { uuid: 'inst-last-week', start_time: at(7 * 24 * 60) }]),
    report: vi.fn(async () => [
      { registrant_id: 'r1', user_email: 'ann@example.com', duration: 1200 },
      { registrant_id: 'r1', user_email: 'ann@example.com', duration: 630 }, // rejoined
      { user_email: 'BOB@example.com', duration: 300 },
    ]),
    ...over,
  } as never
}

beforeEach(() => {
  tables = {
    calendar_events: [
      { id: 'ev', zoom_event_ref: '123456789', start_time: at(120), end_time: at(60), participation_settled_at: null },
    ],
    ticket_admissions: [
      { id: 'a1', event_id: 'ev', mode: 'online', zoom_ref: 'r1', attendee_email: 'ann@example.com', attended_online_at: at(118), zoom_left_at: at(70) },
      { id: 'a2', event_id: 'ev', mode: 'online', zoom_ref: 'r2', attendee_email: 'bob@example.com', attended_online_at: null, zoom_left_at: null },
      { id: 'a3', event_id: 'ev', mode: 'online', zoom_ref: 'r3', attendee_email: 'cy@example.com', attended_online_at: null, zoom_left_at: null },
    ],
  }
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

const minutes = () => Object.fromEntries(tables.ticket_admissions.map((a) => [a.id, [a.participated_minutes, a.participation_source]]))

describe('journeyFinalize (2611-DEV-890)', () => {
  it('settles from the report: summed rejoins, matched by registrant then email', async () => {
    const z = zoom()
    expect(await journeyFinalize({ supabase: fakeDb(), zoom: z, now: NOW })).toMatchObject({ settled: 1, fromReport: 1 })
    expect(z.report).toHaveBeenCalledWith('123456789', 'inst-today')
    expect(minutes()).toEqual({ a1: [30, 'report'], a2: [5, 'report'], a3: [0, 'report'] })
    expect(tables.calendar_events[0].participation_settled_at).toBe(new Date(NOW).toISOString())
  })

  it('falls back to the webhook span when Zoom refuses the report', async () => {
    const z = zoom({ report: vi.fn(async () => { throw new ZoomError('permanent', 403, 4711) }) })
    expect(await journeyFinalize({ supabase: fakeDb(), zoom: z, now: NOW })).toMatchObject({ settled: 1, fromWebhook: 1 })
    expect(minutes()).toEqual({ a1: [48, 'webhook'], a2: [0, 'webhook'], a3: [0, 'webhook'] })
  })

  it('leaves the session for the next run on a transient failure', async () => {
    const z = zoom({ instances: vi.fn(async () => { throw new ZoomError('retryable', 503) }) })
    expect(await journeyFinalize({ supabase: fakeDb(), zoom: z, now: NOW })).toMatchObject({ settled: 0, failed: 1 })
    expect(tables.calendar_events[0].participation_settled_at).toBeNull()
  })

  it('waits while Zoom has not listed the session yet, then falls back', async () => {
    const z = zoom({ instances: vi.fn(async () => []) })
    expect(await journeyFinalize({ supabase: fakeDb(), zoom: z, now: NOW })).toMatchObject({ waiting: 1 })
    expect(tables.calendar_events[0].participation_settled_at).toBeNull()
    expect(await journeyFinalize({ supabase: fakeDb(), zoom: z, now: NOW + 2 * 60 * 60_000 })).toMatchObject({ fromWebhook: 1 })
  })

  it('only looks at sessions that ended 30 minutes to 7 days ago, once', async () => {
    tables.calendar_events.push(
      { id: 'soon', zoom_event_ref: '1', start_time: at(40), end_time: at(10), participation_settled_at: null },
      { id: 'old', zoom_event_ref: '2', start_time: at(8 * 24 * 60 + 60), end_time: at(8 * 24 * 60), participation_settled_at: null },
      { id: 'plain', zoom_event_ref: null, start_time: at(120), end_time: at(60), participation_settled_at: null },
    )
    const z = zoom()
    expect(await journeyFinalize({ supabase: fakeDb(), zoom: z, now: NOW })).toMatchObject({ settled: 1 })
    expect(await journeyFinalize({ supabase: fakeDb(), zoom: z, now: NOW })).toMatchObject({ settled: 0 })
    expect(z.instances).toHaveBeenCalledTimes(1)
  })

  it('settles a session nobody registered for without asking Zoom', async () => {
    tables.ticket_admissions = []
    const z = zoom()
    expect(await journeyFinalize({ supabase: fakeDb(), zoom: z, now: NOW })).toMatchObject({ settled: 1 })
    expect(z.instances).not.toHaveBeenCalled()
  })
})

describe('pieces', () => {
  it('picks the past session nearest the event start, within 4 hours', () => {
    const list = [{ uuid: 'a', start_time: '2026-12-01T17:05:00Z' }, { uuid: 'b', start_time: '2026-11-24T17:00:00Z' }]
    expect(pickInstance(list, '2026-12-01T17:00:00Z')?.uuid).toBe('a')
    expect(pickInstance(list, '2026-12-03T17:00:00Z')).toBeNull()
  })
  it('caps the webhook span at the event end and needs a join', () => {
    const a = { id: 'x', zoom_ref: null, attendee_email: null, attended_online_at: '2026-12-01T17:00:00Z', zoom_left_at: null }
    expect(minutesFromWebhook(a, '2026-12-01T18:00:00Z')).toBe(60)
    expect(minutesFromWebhook({ ...a, zoom_left_at: '2026-12-01T19:00:00Z' }, '2026-12-01T18:00:00Z')).toBe(60)
    expect(minutesFromWebhook({ ...a, attended_online_at: null }, '2026-12-01T18:00:00Z')).toBe(0)
  })
  it('rounds report seconds down to whole minutes', () => {
    const adm = [{ id: 'x', zoom_ref: 'r', attendee_email: null, attended_online_at: null, zoom_left_at: null }]
    expect(minutesFromReport([{ registrant_id: 'r', duration: 119 }], adm).get('x')).toBe(1)
  })
})
