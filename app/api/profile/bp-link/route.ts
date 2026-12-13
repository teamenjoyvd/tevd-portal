import { withProfile } from '@/lib/supabase/with-profile'
import { memberBpCode } from '@/lib/server/bp/links'

/** GET: the member's permanent /bp link (ADR-024, 2612-DEV-1027), made on first ask. Guests have none. */
export async function GET(): Promise<Response> {
  const ctx = await withProfile()
  if (ctx.response) return ctx.response
  const { supabase, profile } = ctx
  if (!profile) return Response.json({ error: 'Profile not found' }, { status: 404 })
  if (profile.role === 'guest') return Response.json({ error: 'Guests have no invite link' }, { status: 403 })
  try {
    return Response.json({ code: await memberBpCode(supabase, profile.id) })
  } catch (err) {
    console.error('[GET /api/profile/bp-link]', err instanceof Error ? err.name : 'error')
    return Response.json({ error: 'Could not load the link' }, { status: 500 })
  }
}
