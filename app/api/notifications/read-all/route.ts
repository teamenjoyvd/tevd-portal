import { auth } from '@clerk/nextjs/server'
import { resolveCaller, serverError, unauthorized } from '../caller'

/** POST /api/notifications/read-all — marks every unread notification of the caller read. */
export async function POST() {
  const { userId } = await auth()
  if (!userId) return unauthorized()

  const caller = await resolveCaller(userId)
  if (!caller.ok) return caller.response

  const { error } = await caller.supabase
    .from('member_notifications')
    .update({ is_read: true })
    .eq('profile_id', caller.profileId)
    .eq('is_read', false)
    .is('deleted_at', null)

  if (error) return serverError('read all', error, 'Could not mark notifications read')
  return Response.json({ success: true })
}
