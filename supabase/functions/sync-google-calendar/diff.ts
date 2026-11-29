/**
 * [2611-DEV-770] Has a Google event's synced data changed since the last sync?
 *
 * The sync used to upsert every existing event every hour. Postgres writes a
 * new row version for an UPDATE even when every value is the same, and the
 * column-list trigger `trg_reschedule_guest_reminders` fires whenever start_time
 * or title is in the SET list. Rows whose synced fields are unchanged are now
 * left alone.
 *
 * Import-free and Deno-global-free, so vitest can load it (see reconcile.ts).
 */

/** The columns the sync writes on an existing row. */
export const SYNCED_FIELDS = [
  'title',
  'description',
  'meeting_url',
  'location',
  'start_time',
  'end_time',
  'week_number',
  'is_all_day',
] as const

const TIMESTAMP_FIELDS = new Set<string>(['start_time', 'end_time'])

/** '' and null/undefined are the same "no value"; the payload already maps '' to null. */
function blankToNull(v: unknown): unknown {
  return v === '' || v === undefined ? null : v
}

function sameValue(field: string, stored: unknown, next: unknown): boolean {
  const a = blankToNull(stored)
  const b = blankToNull(next)
  if (a === null || b === null) return a === b
  if (TIMESTAMP_FIELDS.has(field)) {
    // Google sends offset ISO strings ('…T19:00:00+02:00'), Postgres returns
    // '…T17:00:00+00:00': compare the instants, never the strings.
    const ta = new Date(String(a)).getTime()
    const tb = new Date(String(b)).getTime()
    if (Number.isNaN(ta) || Number.isNaN(tb)) return String(a) === String(b)
    return ta === tb
  }
  return a === b
}

/** True when any synced field of `payload` differs from `stored`. */
export function syncedFieldsChanged(
  stored: Record<string, unknown>,
  payload: Record<string, unknown>,
): boolean {
  return SYNCED_FIELDS.some((f) => !sameValue(f, stored[f], payload[f]))
}

/**
 * [2611-DEV-865] Should the sync write this existing event?
 *
 * A Zoom row that took over its Google copy (2611-DEV-851) holds the Google
 * event id, so every sync matches it as an existing event. Zoom owns its title,
 * description and times, and the site owns its location (ADR-017 amendment):
 * the sync never writes its content. Deletion and cancellation are decided
 * elsewhere and are unchanged.
 */
export function shouldUpdateExisting(
  stored: Record<string, unknown> | undefined,
  payload: Record<string, unknown>,
): boolean {
  if (stored === undefined) return true
  if (stored.source === 'zoom') return false
  return syncedFieldsChanged(stored, payload)
}
