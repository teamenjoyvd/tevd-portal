import { describe, expect, it } from 'vitest'
import { SYNCED_FIELDS } from '@/supabase/functions/sync-google-calendar/diff'
import { checkSyncedFields, isSyncedField, SYNCED_FIELDS_BY_SOURCE, withoutSyncedFields } from './synced-fields'

describe('synced fields (2611-DEV-867)', () => {
  it('lists exactly what the Google sync writes, apart from is_all_day', () => {
    expect([...SYNCED_FIELDS_BY_SOURCE.google].sort()).toEqual(SYNCED_FIELDS.filter((f) => f !== 'is_all_day').sort())
  })

  it('leaves location and the meeting link to the site on Zoom events, and portal events alone', () => {
    expect(isSyncedField('zoom', 'title')).toBe(true)
    expect(isSyncedField('zoom', 'location')).toBe(false)
    expect(isSyncedField('zoom', 'meeting_url')).toBe(false)
    expect(isSyncedField('portal', 'title')).toBe(false)
    expect(isSyncedField(null, 'title')).toBe(false)
  })

  it('the form leaves synced fields out', () => {
    expect(withoutSyncedFields('zoom', { title: 'x', location: 'Sofia', category: 'N21' })).toEqual({ location: 'Sofia', category: 'N21' })
    expect(withoutSyncedFields('portal', { title: 'x' })).toEqual({ title: 'x' })
  })

  const stored = {
    title: 'Tuesday training', description: null, start_time: '2026-12-01T17:00:00+00:00',
    end_time: '2026-12-01T18:30:00+00:00', week_number: 49, location: null, meeting_url: null,
  }

  it('drops a synced field sent with its stored value, same instant or blank included', () => {
    const r = checkSyncedFields('google', stored, {
      title: 'Tuesday training', description: '', start_time: '2026-12-01T17:00:00.000Z', category: 'Personal',
    })
    expect(r).toEqual({ update: { category: 'Personal' }, changed: [] })
  })

  it('lists a changed synced field', () => {
    const r = checkSyncedFields('zoom', stored, { title: 'Renamed', end_time: '2026-12-01T19:00:00.000Z', location: 'Hall' })
    expect(r.changed).toEqual(['title', 'end_time'])
    expect(r.update).toEqual({ location: 'Hall' })
  })

  it('passes everything through for a portal event', () => {
    expect(checkSyncedFields('portal', stored, { title: 'Renamed' })).toEqual({ update: { title: 'Renamed' }, changed: [] })
  })
})
