/**
 * [2611-DEV-867] Fields of a calendar event that a sync owns, by source.
 *
 * - google: the Google Calendar sync rewrites these hourly whenever they differ
 *   from Google (`SYNCED_FIELDS` in supabase/functions/sync-google-calendar/diff.ts;
 *   `is_all_day` is not in the admin form). A test keeps the two lists equal.
 * - zoom: the Zoom import rewrites these on every import (lib/server/zoom/sessions.ts,
 *   ADR-017 amendment). Location, meeting link and everything else are the site's.
 * - portal: created on the site, nothing is synced.
 *
 * An edit to one of these would save and then be overwritten, so the admin form
 * shows them read-only and the edit API refuses a change.
 */
export const SYNCED_FIELDS_BY_SOURCE = {
  google: ['title', 'description', 'start_time', 'end_time', 'week_number', 'location', 'meeting_url'],
  zoom: ['title', 'description', 'start_time', 'end_time', 'week_number'],
  portal: [],
} as const satisfies Record<string, readonly string[]>

export function syncedFields(source: string | null | undefined): readonly string[] {
  if (source === 'google' || source === 'zoom') return SYNCED_FIELDS_BY_SOURCE[source]
  return []
}

export function isSyncedField(source: string | null | undefined, field: string): boolean {
  return syncedFields(source).includes(field)
}

/** The body without the fields the source's sync owns: what the admin form sends. */
export function withoutSyncedFields<T extends Record<string, unknown>>(source: string | null | undefined, body: T): Partial<T> {
  const owned = syncedFields(source)
  return Object.fromEntries(Object.entries(body).filter(([k]) => !owned.includes(k))) as Partial<T>
}

const TIMESTAMPS = new Set(['start_time', 'end_time'])

function same(field: string, a: unknown, b: unknown): boolean {
  const x = a === '' || a === undefined ? null : a
  const y = b === '' || b === undefined ? null : b
  if (x === null || y === null) return x === y
  if (TIMESTAMPS.has(field)) {
    const tx = Date.parse(String(x))
    const ty = Date.parse(String(y))
    if (!Number.isNaN(tx) && !Number.isNaN(ty)) return tx === ty
  }
  return x === y
}

/**
 * Splits an update for an event of `source`: synced fields with the stored value
 * are dropped (a client re-sending them changes nothing), synced fields with a
 * different value are listed in `changed` and must be refused.
 */
export function checkSyncedFields(
  source: string | null | undefined,
  stored: Record<string, unknown>,
  update: Record<string, unknown>,
): { update: Record<string, unknown>; changed: string[] } {
  const owned = syncedFields(source)
  const kept: Record<string, unknown> = {}
  const changed: string[] = []
  for (const [key, value] of Object.entries(update)) {
    if (!owned.includes(key)) kept[key] = value
    else if (!same(key, stored[key], value)) changed.push(key)
  }
  return { update: kept, changed }
}
