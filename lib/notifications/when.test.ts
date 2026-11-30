import { describe, expect, it } from 'vitest'
import { dayGroup, groupByDay, notificationTime } from '@/lib/notifications/when'
import { translate } from '@/lib/i18n/translations'
import type { TranslationKey } from '@/lib/i18n/translations'

// Wednesday 2 December 2026, 10:00 in Sofia (EET, UTC+2).
const NOW = '2026-12-02T08:00:00.000Z'
const t = (k: TranslationKey) => translate(k, 'en')

describe('dayGroup (2611-DEV-881)', () => {
  it('uses Sofia calendar days, not UTC', () => {
    // 23:30 UTC on 1 Dec is 01:30 on 2 Dec in Sofia: today.
    expect(dayGroup('2026-12-01T23:30:00.000Z', NOW)).toBe('today')
    // 21:30 UTC on 1 Dec is 23:30 on 1 Dec in Sofia: yesterday.
    expect(dayGroup('2026-12-01T21:30:00.000Z', NOW)).toBe('yesterday')
  })

  it('starts the week on Monday', () => {
    expect(dayGroup('2026-11-30T10:00:00.000Z', NOW)).toBe('week')    // Monday
    expect(dayGroup('2026-11-29T10:00:00.000Z', NOW)).toBe('earlier') // Sunday
  })

  it('treats a future timestamp (clock skew) as today', () => {
    expect(dayGroup('2026-12-02T09:00:00.000Z', NOW)).toBe('today')
  })
})

describe('groupByDay', () => {
  it('cuts rows in feed order into consecutive groups', () => {
    const rows = [
      { id: 'a', created_at: '2026-12-02T07:00:00.000Z' },
      { id: 'b', created_at: '2026-12-02T06:00:00.000Z' },
      { id: 'c', created_at: '2026-12-01T10:00:00.000Z' },
      { id: 'd', created_at: '2026-11-20T10:00:00.000Z' },
    ]
    expect(groupByDay(rows, NOW).map(g => [g.group, g.rows.map(r => r.id)])).toEqual([
      ['today', ['a', 'b']],
      ['yesterday', ['c']],
      ['earlier', ['d']],
    ])
  })
})

describe('notificationTime', () => {
  it('is relative today and absolute before', () => {
    expect(notificationTime('2026-12-02T07:55:00.000Z', NOW, t, 'en')).toBe(`5${t('home.time.minutesAgo')}`)
    expect(notificationTime('2026-12-01T10:00:00.000Z', NOW, t, 'en')).toBe('12:00')
    expect(notificationTime('2026-11-30T10:00:00.000Z', NOW, t, 'en')).toBe('Mon 12:00')
    expect(notificationTime('2026-11-20T10:00:00.000Z', NOW, t, 'en')).toBe('20.11.2026, 12:00')
  })
})
