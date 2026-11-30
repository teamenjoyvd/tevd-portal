// Shared by the /api/notifications routes (2611-DEV-881): resolve the signed-in
// member's profile once, the same way in every handler. Each handler still runs
// its own `auth()` check first. Not a route: Next only serves files named route.ts.

import { createServiceClient } from '@/lib/supabase/service'
import { getCallerProfile } from '@/lib/supabase/guards'

export type NotificationCaller =
  | { ok: true; profileId: string; supabase: ReturnType<typeof createServiceClient> }
  | { ok: false; response: Response }

export async function resolveCaller(userId: string): Promise<NotificationCaller> {
  const supabase = createServiceClient()
  const profile = await getCallerProfile(userId, supabase)
  if (!profile) return { ok: false, response: Response.json({ error: 'Profile not found' }, { status: 404 }) }
  return { ok: true, profileId: profile.id, supabase }
}

export function unauthorized(): Response {
  return Response.json({ error: 'Unauthorized' }, { status: 401 })
}

/** Log the database detail server-side; the client gets a generic message. */
export function serverError(context: string, detail: unknown, message = 'Something went wrong'): Response {
  console.error(`[notifications] ${context}:`, detail)
  return Response.json({ error: message }, { status: 500 })
}
