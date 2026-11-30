// lib/notifications/when.ts — day groups and row times for the notification
// feed (2611-DEV-881). Sofia calendar days, weeks start Monday (AGENTS.md).

import type { TranslationKey } from '@/lib/i18n/translations'
import { formatDateTime, formatTime, formatWeekdayShort, timeAgoMs, toSofiaLocalInput } from '@/lib/format'

export type DayGroup = 'today' | 'yesterday' | 'week' | 'earlier'

export const DAY_GROUP_LABELS: Record<DayGroup, TranslationKey> = {
  today: 'notif.group.today',
  yesterday: 'notif.group.yesterday',
  week: 'notif.group.week',
  earlier: 'notif.group.earlier',
}

const DAY_MS = 86_400_000

/** Whole Sofia calendar days since 1970, so day differences ignore DST. */
function sofiaDayNumber(iso: string): number {
  const [y, m, d] = toSofiaLocalInput(iso).slice(0, 10).split('-').map(Number)
  return Math.floor(Date.UTC(y, m - 1, d) / DAY_MS)
}

export function dayGroup(iso: string, nowIso: string): DayGroup {
  const today = sofiaDayNumber(nowIso)
  const diff = today - sofiaDayNumber(iso)
  if (diff <= 0) return 'today'
  if (diff === 1) return 'yesterday'
  // 1970-01-01 was a Thursday: day 0 -> 3 days after Monday.
  const daysSinceMonday = (today + 3) % 7
  return diff <= daysSinceMonday ? 'week' : 'earlier'
}

/** Rows in feed order, cut into consecutive day groups. */
export function groupByDay<T extends { created_at: string }>(
  rows: T[],
  nowIso: string,
): { group: DayGroup; rows: T[] }[] {
  const out: { group: DayGroup; rows: T[] }[] = []
  for (const row of rows) {
    const group = dayGroup(row.created_at, nowIso)
    const last = out[out.length - 1]
    if (last && last.group === group) last.rows.push(row)
    else out.push({ group, rows: [row] })
  }
  return out
}

/** "5m ago" today, "14:30" yesterday, "Tue 14:30" this week, "18.03.2026, 14:30" before. */
export function notificationTime(
  iso: string,
  nowIso: string,
  t: (k: TranslationKey) => string,
  lang: 'en' | 'bg',
): string {
  switch (dayGroup(iso, nowIso)) {
    case 'today':
      return timeAgoMs(Math.max(0, Date.parse(nowIso) - Date.parse(iso)), t)
    case 'yesterday':
      return formatTime(iso)
    case 'week':
      return `${formatWeekdayShort(iso, lang)} ${formatTime(iso)}`
    default:
      return formatDateTime(iso)
  }
}
