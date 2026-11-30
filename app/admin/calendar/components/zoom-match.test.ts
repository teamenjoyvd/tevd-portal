import { describe, expect, it } from 'vitest'
import { suggestWebinar } from './zoom-match'
import type { ZoomWebinarOption } from '@/app/api/admin/zoom/series/route'

const w = (id: string, start_time: string | null, linked: string | null = null): ZoomWebinarOption =>
  ({ id, topic: `T${id}`, type: 5, start_time, linked })

describe('suggestWebinar', () => {
  it('returns the one unlinked webinar at the same instant, across time zones', () => {
    expect(suggestWebinar([w('1', '2026-12-01T18:00:00Z'), w('2', '2026-12-01T19:00:00Z')], '2026-12-01T20:00:00+02:00')?.id).toBe('1')
  })
  it('ignores linked webinars', () => {
    expect(suggestWebinar([w('1', '2026-12-01T18:00:00Z', 'ev')], '2026-12-01T18:00:00Z')).toBeNull()
  })
  it('returns null when several match', () => {
    expect(suggestWebinar([w('1', '2026-12-01T18:00:00Z'), w('2', '2026-12-01T18:00:00Z')], '2026-12-01T18:00:00Z')).toBeNull()
  })
  it('returns null with no start or no match', () => {
    expect(suggestWebinar([w('1', null)], '2026-12-01T18:00:00Z')).toBeNull()
    expect(suggestWebinar([w('1', '2026-12-01T18:00:00Z')], null)).toBeNull()
    expect(suggestWebinar([w('1', '2026-12-01T18:00:00Z')], '2026-12-01T18:30:00Z')).toBeNull()
  })
})
