import { auth } from '@clerk/nextjs/server'
import { parseNotificationUpdate } from '@/lib/notifications/feed-query'
import { resolveCaller, serverError, unauthorized } from '../caller'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const { userId } = await auth()
  if (!userId) return unauthorized()

  if (!UUID.test(id)) return Response.json({ error: 'Not found' }, { status: 404 })

  const update = parseNotificationUpdate(await req.json().catch(() => null))
  if (!update) return Response.json({ error: 'No valid fields to update' }, { status: 400 })

  const caller = await resolveCaller(userId)
  if (!caller.ok) return caller.response

  const { data, error } = await caller.supabase
    .from('member_notifications')
    .update(update)
    .eq('id', id)
    .eq('profile_id', caller.profileId)
    .is('deleted_at', null)
    .select('id, profile_id, type, title, message, action_url, is_read, created_at, deleted_at')
    .maybeSingle()

  if (error) return serverError('update', error, 'Could not update the notification')
  if (!data) return Response.json({ error: 'Not found' }, { status: 404 })
  return Response.json(data)
}
