import { auth } from '@clerk/nextjs/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/service'
import { consumeShareVisitSlot } from '@/lib/rate-limit'

/**
 * 2612-DEV-921: the register page's beacon for an invite-link open. Public (a
 * guest has no account) and always 204, so it says nothing about which tokens
 * exist. Only the page's script calls it, so link-preview bots, which run no
 * scripts, aren't counted. The database decides whether the open counts: an
 * active link, not its owner. Nothing is stored in the browser.
 */
const bodySchema = z.union([
  z.object({ token: z.string().min(1).max(200) }),
  // 2612-DEV-1027: a member's personal /bp link, /bp?s=<code>.
  z.object({ bp: z.string().regex(/^[a-z0-9]{8}$/) }),
])

const done = () => new Response(null, { status: 204 })

export async function POST(req: Request) {
  const body = bodySchema.safeParse(await req.json().catch(() => null))
  if (!body.success) return done()

  const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim()
  if (!(await consumeShareVisitSlot(ip === '' ? 'unknown' : ip))) return done()

  const supabase = createServiceClient()
  let profileId: string | null = null
  const { userId } = await auth()
  if (userId) {
    const { data } = await supabase.from('profiles').select('id').eq('clerk_id', userId).maybeSingle()
    profileId = data?.id ?? null
  }

  const userAgent = req.headers.get('user-agent') ?? ''
  const { error } = 'bp' in body.data
    ? await supabase.rpc('record_bp_link_open', { p_code: body.data.bp, p_ip: ip, p_user_agent: userAgent, p_profile_id: profileId })
    : await supabase.rpc('record_share_link_visit', { p_token: body.data.token, p_ip: ip, p_user_agent: userAgent, p_profile_id: profileId })
  if (error) console.error('link visit not recorded', { code: error.code, message: error.message })
  return done()
}
