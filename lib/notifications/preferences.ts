// lib/notifications/preferences.ts — member notification preferences
// (2611-DEV-881).
//
// Storage: notification_preferences (one row per profile, absent = all on).
//   in_app_enabled / email_enabled  global switches
//   preferences                     { in_app: { <type>: false }, email: { <template>: false } }
//
// Keys are stored per type / per email template, not per category, so the SQL
// gate (migration 20261130000100) needs no category knowledge. This module and
// lib/notifications/registry.ts own the grouping.
//
// In-app delivery is enforced in the database. Email delivery is enforced by
// sendNotificationEmail (lib/email/send.ts) when the caller names the
// recipient's profile.

import type { SupabaseClient } from '@supabase/supabase-js'
import { CATEGORIES, type CategoryId } from '@/lib/notifications/registry'

export type PreferencesRow = {
  in_app_enabled: boolean
  email_enabled: boolean
  preferences: unknown
}

/** One category's switches; null where that channel does not exist for it. */
export type CategoryState = { inApp: boolean | null; email: boolean | null }

export type PreferenceState = {
  inAppEnabled: boolean
  emailEnabled: boolean
  categories: Record<CategoryId, CategoryState>
}

type KeyMap = Record<string, boolean>

function channelMap(preferences: unknown, channel: 'in_app' | 'email'): KeyMap {
  if (!preferences || typeof preferences !== 'object') return {}
  const value = (preferences as Record<string, unknown>)[channel]
  if (!value || typeof value !== 'object') return {}
  return value as KeyMap
}

/** Only a literal `false` turns a key off, matching the SQL gate (fail open). */
function isOn(map: KeyMap, key: string): boolean {
  return map[key] !== false
}

/** The state the preferences sheet shows. A category reads on only when every key in it is on. */
export function derivePreferenceState(row: PreferencesRow | null): PreferenceState {
  const inApp = channelMap(row?.preferences, 'in_app')
  const email = channelMap(row?.preferences, 'email')
  const categories = {} as Record<CategoryId, CategoryState>
  for (const c of CATEGORIES) {
    categories[c.id] = {
      inApp: c.types.length > 0 ? c.types.every(t => isOn(inApp, t)) : null,
      email: c.emailTemplates.length > 0 ? c.emailTemplates.every(t => isOn(email, t)) : null,
    }
  }
  return {
    inAppEnabled: row?.in_app_enabled !== false,
    emailEnabled: row?.email_enabled !== false,
    categories,
  }
}

/**
 * The jsonb to store for a set of category switches. Only `false` keys are
 * written, so a category switched back on leaves no residue, and a type added
 * to a category later starts on.
 */
export function buildPreferencesJson(
  categories: Partial<Record<CategoryId, Partial<CategoryState>>>,
): { in_app: KeyMap; email: KeyMap } {
  const in_app: KeyMap = {}
  const email: KeyMap = {}
  for (const c of CATEGORIES) {
    const s = categories[c.id]
    if (s?.inApp === false) for (const t of c.types) in_app[t] = false
    if (s?.email === false) for (const t of c.emailTemplates) email[t] = false
  }
  return { in_app, email }
}

/** Whether a notification email with this template may go to this member. */
export function emailAllowed(row: PreferencesRow | null, template: string): boolean {
  if (!row) return true
  if (row.email_enabled === false) return false
  return isOn(channelMap(row.preferences, 'email'), template)
}

export async function loadPreferencesRow(
  supabase: SupabaseClient,
  profileId: string,
): Promise<PreferencesRow | null> {
  const { data, error } = await supabase
    .from('notification_preferences')
    .select('in_app_enabled, email_enabled, preferences')
    .eq('profile_id', profileId)
    .maybeSingle()
  if (error) throw new Error(`notification_preferences read failed: ${error.message}`)
  return (data as PreferencesRow | null) ?? null
}
