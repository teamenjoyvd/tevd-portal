import { rememberEmailLanguage, siteLanguage } from '@/lib/server/email-language'
import { resolveProfileEmail, type ProfileEmailFields } from '@/lib/server/profile-email'
import { withProfile } from '@/lib/supabase/with-profile'

/**
 * 2612-DEV-1062: a signed-in member's emails follow the language they use. The
 * language is read from the site's own cookie, so there is no body.
 */
export async function POST(): Promise<Response> {
  const ctx = await withProfile<ProfileEmailFields>('contact_email, clerk_id')
  if (ctx.response) return ctx.response
  if (ctx.profile === null) return Response.json({ error: 'Profile not found' }, { status: 404 })
  await rememberEmailLanguage(ctx.supabase, await resolveProfileEmail(ctx.profile), await siteLanguage())
  return Response.json({ ok: true })
}
