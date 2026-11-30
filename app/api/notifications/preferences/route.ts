import { auth } from '@clerk/nextjs/server'
import { CATEGORIES, type CategoryId } from '@/lib/notifications/registry'
import {
  buildPreferencesJson,
  derivePreferenceState,
  loadPreferencesRow,
  type CategoryState,
} from '@/lib/notifications/preferences'
import { resolveCaller, serverError, unauthorized } from '../caller'

/**
 * GET /api/notifications/preferences — the caller's switches, grouped by
 * category (2611-DEV-881). A member with no row gets everything on.
 */
export async function GET() {
  const { userId } = await auth()
  if (!userId) return unauthorized()

  const caller = await resolveCaller(userId)
  if (!caller.ok) return caller.response

  try {
    const row = await loadPreferencesRow(caller.supabase, caller.profileId)
    return Response.json(derivePreferenceState(row))
  } catch (err) {
    return serverError('preferences read', err, 'Could not load preferences')
  }
}

/**
 * PUT /api/notifications/preferences — replaces the caller's switches.
 *   { inAppEnabled: boolean, emailEnabled: boolean,
 *     categories: { <categoryId>: { inApp?: boolean, email?: boolean } } }
 * Unknown categories and non-boolean values are refused, not ignored.
 */
export async function PUT(req: Request) {
  const { userId } = await auth()
  if (!userId) return unauthorized()

  const body = await req.json().catch(() => null)
  const parsed = parseBody(body)
  if (!parsed) return Response.json({ error: 'Bad request' }, { status: 400 })

  const caller = await resolveCaller(userId)
  if (!caller.ok) return caller.response

  const { error } = await caller.supabase
    .from('notification_preferences')
    .upsert(
      {
        profile_id: caller.profileId,
        in_app_enabled: parsed.inAppEnabled,
        email_enabled: parsed.emailEnabled,
        preferences: buildPreferencesJson(parsed.categories),
      },
      { onConflict: 'profile_id' },
    )

  if (error) return serverError('preferences write', error, 'Could not save preferences')

  try {
    const row = await loadPreferencesRow(caller.supabase, caller.profileId)
    return Response.json(derivePreferenceState(row))
  } catch (err) {
    return serverError('preferences reread', err, 'Could not load preferences')
  }
}

type Body = {
  inAppEnabled: boolean
  emailEnabled: boolean
  categories: Partial<Record<CategoryId, Partial<CategoryState>>>
}

function parseBody(body: unknown): Body | null {
  if (!body || typeof body !== 'object') return null
  const b = body as Record<string, unknown>
  if (typeof b.inAppEnabled !== 'boolean' || typeof b.emailEnabled !== 'boolean') return null

  const categories: Body['categories'] = {}
  const raw = b.categories ?? {}
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const known = new Set<string>(CATEGORIES.map(c => c.id))
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!known.has(id) || !value || typeof value !== 'object') return null
    const v = value as Record<string, unknown>
    const state: Partial<CategoryState> = {}
    for (const key of ['inApp', 'email'] as const) {
      if (v[key] === undefined || v[key] === null) continue
      if (typeof v[key] !== 'boolean') return null
      state[key] = v[key] as boolean
    }
    categories[id as CategoryId] = state
  }
  return { inAppEnabled: b.inAppEnabled, emailEnabled: b.emailEnabled, categories }
}
