import { auth } from '@clerk/nextjs/server'
import { resolveCaller, serverError, unauthorized } from '../caller'

/**
 * GET /api/notifications/unread-count — { count } for the header bell
 * (2611-DEV-881). The bell used to fetch and poll the whole feed just to count
 * it. A head-only count rides the partial index notifications_is_read_idx.
 */
export async function GET() {
  const { userId } = await auth()
  if (!userId) return unauthorized()

  const caller = await resolveCaller(userId)
  if (!caller.ok) return caller.response

  const { count, error } = await caller.supabase
    .from('member_notifications')
    .select('id', { count: 'exact', head: true })
    .eq('profile_id', caller.profileId)
    .eq('is_read', false)
    .is('deleted_at', null)

  if (error) return serverError('unread count', error, 'Could not count notifications')
  return Response.json({ count: count ?? 0 })
}
