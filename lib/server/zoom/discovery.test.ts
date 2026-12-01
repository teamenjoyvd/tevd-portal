/**
 * 2612-DEV-917: Zoom discovery records every upcoming webinar and imports none.
 * Zoom is mocked; the database is an in-memory stand-in for the PostgREST calls.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ZoomWebinar, ZoomWebinarListItem } from './client'

type Row = Record<string, unknown>
let db: Record<string, Row[]>

function table(name: string) {
  const filters: ((r: Row) => boolean)[] = []
  let patch: Row | null = null
  let upsert: Row[] | null = null
  let single = false
  const rows = () => (db[name] ??= [])
  const q: Record<string, unknown> = {
    select: () => q,
    eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), q),
    in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), q),
    update: (p: Row) => ((patch = p), q),
    upsert: (input: Row[]) => ((upsert = input), q),
    maybeSingle: () => ((single = true), q),
    then: (resolve: (v: unknown) => void) => {
      if (upsert) {
        for (const row of upsert) {
          const existing = rows().find((r) => r.webinar_id === row.webinar_id)
          if (existing) Object.assign(existing, row)
          else rows().push({ first_seen_at: 'now', ...row })
        }
        return resolve({ data: null, error: null })
      }
      const hit = rows().filter((r) => filters.every((f) => f(r)))
      if (patch) hit.forEach((r) => Object.assign(r, patch))
      resolve({ data: single ? (hit[0] ?? null) : hit, error: null })
    },
  }
  return q
}

let listed: ZoomWebinarListItem[] = []
let details: Record<string, Pick<ZoomWebinar, 'type' | 'settings'>> = {}
const getWebinar = vi.fn(async (id: string) => ({ topic: 'x', occurrences: [], ...details[id] }))
vi.mock('./client', () => ({
  listUpcomingWebinars: async () => listed,
  getWebinar: (id: string) => getWebinar(id),
}))

const { discoverWebinars, setIgnored, markImported } = await import('./discovery')
const { refusalReason, settingsFix } = await import('./refusal')
const supabase = { from: table } as never

const ok = { registration_type: 2, approval_type: 1 }

beforeEach(() => {
  db = { calendar_events: [], zoom_webinar_discoveries: [] }
  listed = []
  details = {}
  getWebinar.mockClear()
})

describe('refusalReason', () => {
  it('names the Zoom setting that blocks an import, or null', () => {
    expect(refusalReason({ type: 9, settings: ok })).toBeNull()
    expect(refusalReason({ type: 5, settings: { approval_type: 1 } })).toBeNull()
    expect(refusalReason({ type: 6, settings: ok })).toBe('type')
    expect(refusalReason({ type: 9, settings: { registration_type: 1, approval_type: 1 } })).toBe('registration')
    expect(refusalReason({ type: 9, settings: { registration_type: 2, approval_type: 0 } })).toBe('approval')
    expect(refusalReason({ type: 5, settings: { approval_type: 0 } })).toBe('approval')
  })
})

describe('settingsFix (2612-DEV-976)', () => {
  it('names only the settings an import must write', () => {
    expect(settingsFix({ type: 9, settings: ok })).toBeNull()
    expect(settingsFix({ type: 9, settings: { registration_type: 1, approval_type: 1 } })).toEqual({ registration_type: 2 })
    expect(settingsFix({ type: 9, settings: {} })).toEqual({ registration_type: 2, approval_type: 1 })
    expect(settingsFix({ type: 5, settings: { approval_type: 0 } })).toEqual({ approval_type: 1 })
    expect(settingsFix({ type: 5, settings: { approval_type: 2 } })).toEqual({ approval_type: 1 })
  })

  it('has nothing for a webinar no setting can fix', () => {
    expect(settingsFix({ type: 6, settings: {} })).toBeNull()
  })
})

describe('discoverWebinars', () => {
  it('records new, refused and linked webinars and imports nothing', async () => {
    listed = [
      { id: '111111111', topic: 'Fresh', type: 9, start_time: '2026-12-10T17:00:00Z' },
      { id: '222222222', topic: 'Auto approve', type: 5, start_time: '2026-12-11T17:00:00Z' },
      { id: '333333333', topic: 'No fixed time', type: 6 },
      { id: '444444444', topic: 'Linked', type: 9, start_time: '2026-12-12T17:00:00Z' },
    ]
    details = {
      '111111111': { type: 9, settings: ok },
      '222222222': { type: 5, settings: { approval_type: 0 } },
      '333333333': { type: 6, settings: ok },
    }
    db.calendar_events = [{ id: 'e1', zoom_event_ref: '444444444' }]

    const result = await discoverWebinars(supabase)

    expect(result).toEqual({ seen: 4, firstSeen: 3, fresh: 1, refused: 2 })
    const by = Object.fromEntries(db.zoom_webinar_discoveries.map((r) => [r.webinar_id, r]))
    expect(by['111111111']).toMatchObject({ status: 'new', reason: null, topic: 'Fresh' })
    expect(by['222222222']).toMatchObject({ status: 'refused', reason: 'approval' })
    expect(by['333333333']).toMatchObject({ status: 'refused', reason: 'type', start_time: null })
    expect(by['444444444']).toMatchObject({ status: 'imported', reason: null })
    // A linked webinar needs no settings check; no calendar row was written.
    expect(getWebinar).not.toHaveBeenCalledWith('444444444')
    expect(db.calendar_events).toHaveLength(1)
  })

  it('keeps an ignored webinar ignored without asking Zoom about it again', async () => {
    listed = [{ id: '111111111', topic: 'Not for us', type: 9 }]
    db.zoom_webinar_discoveries = [{ webinar_id: '111111111', status: 'ignored', reason: null }]
    const result = await discoverWebinars(supabase)
    expect(db.zoom_webinar_discoveries[0]).toMatchObject({ status: 'ignored' })
    expect(getWebinar).not.toHaveBeenCalled()
    expect(result.firstSeen).toBe(0)
  })

  it('turns a refused webinar into a new one once its Zoom settings are fixed', async () => {
    listed = [{ id: '111111111', topic: 'Fixed', type: 9 }]
    details = { '111111111': { type: 9, settings: ok } }
    db.zoom_webinar_discoveries = [{ webinar_id: '111111111', status: 'refused', reason: 'approval' }]
    const result = await discoverWebinars(supabase)
    expect(db.zoom_webinar_discoveries[0]).toMatchObject({ status: 'new', reason: null })
    // Already known, so the job does not announce it again.
    expect(result).toMatchObject({ firstSeen: 0, fresh: 1 })
  })

  it('does nothing when Zoom lists no upcoming webinars', async () => {
    expect(await discoverWebinars(supabase)).toEqual({ seen: 0, firstSeen: 0, fresh: 0, refused: 0 })
    expect(db.zoom_webinar_discoveries).toHaveLength(0)
  })
})

describe('setIgnored and markImported', () => {
  it('ignores a new or refused webinar, brings it back, and never touches an imported one', async () => {
    db.zoom_webinar_discoveries = [
      { webinar_id: '111111111', status: 'refused', reason: 'approval' },
      { webinar_id: '222222222', status: 'imported', reason: null },
    ]
    expect(await setIgnored(supabase, '111111111', true)).toBe(true)
    expect(db.zoom_webinar_discoveries[0]).toMatchObject({ status: 'ignored', reason: null })
    expect(await setIgnored(supabase, '111111111', false)).toBe(true)
    expect(db.zoom_webinar_discoveries[0]).toMatchObject({ status: 'new' })
    expect(await setIgnored(supabase, '222222222', true)).toBe(false)
    expect(db.zoom_webinar_discoveries[1]).toMatchObject({ status: 'imported' })
  })

  it('marks a webinar imported as soon as it is linked', async () => {
    db.zoom_webinar_discoveries = [{ webinar_id: '111111111', status: 'new', reason: null }]
    await markImported(supabase, '111111111')
    expect(db.zoom_webinar_discoveries[0]).toMatchObject({ status: 'imported' })
  })
})
