/** [2611-DEV-770] The sync writes an existing event only when a synced field changed. */
import { readFileSync } from 'fs'
import { describe, expect, it } from 'vitest'

import { SYNCED_FIELDS, syncedFieldsChanged } from './diff.ts'

// As Postgres returns it.
const stored = {
  id: 'row-1',
  google_event_id: 'g1',
  source: 'google',
  title: 'Business Preview',
  description: 'Weekly',
  meeting_url: 'https://us02web.zoom.us/j/1',
  location: null,
  start_time: '2026-12-01T17:00:00+00:00',
  end_time: '2026-12-01T18:30:00+00:00',
  week_number: 49,
  is_all_day: false,
}

// As the sync builds it from Google's response.
const payload = {
  google_event_id: 'g1',
  title: 'Business Preview',
  description: 'Weekly',
  meeting_url: 'https://us02web.zoom.us/j/1',
  location: null,
  start_time: '2026-12-01T19:00:00+02:00',
  end_time: '2026-12-01T20:30:00+02:00',
  week_number: 49,
  is_all_day: false,
}

describe('syncedFieldsChanged', () => {
  it('leaves an unchanged event alone, though Google formats the times differently', () => {
    expect(syncedFieldsChanged(stored, payload)).toBe(false)
  })

  it('updates on a changed title', () => {
    expect(syncedFieldsChanged(stored, { ...payload, title: 'Business Preview (moved)' })).toBe(true)
  })

  it('updates when the instant moves', () => {
    expect(syncedFieldsChanged(stored, { ...payload, start_time: '2026-12-01T19:30:00+02:00' })).toBe(true)
  })

  it('treats null and empty description as the same', () => {
    expect(syncedFieldsChanged({ ...stored, description: '' }, { ...payload, description: null })).toBe(false)
    expect(syncedFieldsChanged({ ...stored, description: null }, { ...payload, description: '' })).toBe(false)
  })

  it('updates when a value appears or disappears', () => {
    expect(syncedFieldsChanged(stored, { ...payload, location: 'Sofia' })).toBe(true)
    expect(syncedFieldsChanged(stored, { ...payload, meeting_url: null })).toBe(true)
  })

  it('compares the derived and boolean fields too', () => {
    expect(syncedFieldsChanged(stored, { ...payload, week_number: 50 })).toBe(true)
    expect(syncedFieldsChanged(stored, { ...payload, is_all_day: true })).toBe(true)
  })

  it('compares all-day dates as instants as well', () => {
    const allDay = { ...stored, is_all_day: true, start_time: '2026-11-30T22:00:00+00:00' }
    expect(syncedFieldsChanged(allDay, { ...payload, is_all_day: true, start_time: '2026-12-01T00:00:00+02:00' })).toBe(false)
  })

  it('ignores columns the sync does not write', () => {
    expect(syncedFieldsChanged({ ...stored, category: 'Personal', access_roles: ['admin'] }, payload)).toBe(false)
  })
})

describe('the sync reads what it compares', () => {
  it('selects every synced column for existing rows', () => {
    const src = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
    const select = /\.select\('(id, google_event_id, source[^']*)'\)/.exec(src)?.[1] ?? ''
    const columns = select.split(',').map((c) => c.trim())
    // A missing column reads as null, so that field would look changed on every run.
    for (const field of SYNCED_FIELDS) expect(columns).toContain(field)
  })
})
