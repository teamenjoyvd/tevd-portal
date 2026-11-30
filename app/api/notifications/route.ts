import { auth } from '@clerk/nextjs/server'
import { ServerTiming } from '@/lib/server-timing'
import { parseFeedQuery } from '@/lib/notifications/feed-query'
import { resolveCaller, serverError, unauthorized } from './caller'

/**
 * GET /api/notifications — the caller's feed, newest first, soft-deleted rows
 * excluded. Still a bare array, so a tab running the previous bundle keeps
 * working through a deploy.
 *
 *   limit     rows to return (default 100, max 100)
 *   before    ISO created_at cursor: rows at or older than it. Inclusive on
 *             purpose: one trigger can give a member several rows with the
 *             same created_at, and a strict `<` would skip the rest of them at
 *             a page break. The client drops the repeats by id.
 *   category  a registry category id (lib/notifications/registry.ts)
 *   status    unread | read
 *   q         text searched in title and message
 */
export async function GET(req: Request) {
  // Segments in the Server-Timing header (2608-DEV-763).
  const t = new ServerTiming()
  return t.apply(await list(req, t))
}

async function list(req: Request, t: ServerTiming): Promise<Response> {
  const { userId } = await t.time('auth', () => auth())
  if (!userId) return unauthorized()

  const caller = await t.time('profile', () => resolveCaller(userId))
  if (!caller.ok) return caller.response

  const q = parseFeedQuery(new URL(req.url).searchParams)

  let query = caller.supabase
    .from('member_notifications')
    .select('id, profile_id, type, title, message, action_url, is_read, created_at, deleted_at')
    .eq('profile_id', caller.profileId)
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(q.limit)

  if (q.before) query = query.lte('created_at', q.before)
  if (q.types) query = query.in('type', q.types)
  if (q.status !== 'all') query = query.eq('is_read', q.status === 'read')
  if (q.q) query = query.or(`title.ilike.*${q.q}*,message.ilike.*${q.q}*`)

  const { data, error } = await t.time('notifications', () => query)
  if (error) return serverError('list', error, 'Could not load notifications')
  return Response.json(data)
}

/** DELETE /api/notifications { all: true } — soft-deletes the caller's whole feed. */
export async function DELETE(req: Request) {
  const { userId } = await auth()
  if (!userId) return unauthorized()

  const body = await req.json().catch(() => ({}))
  if (body?.all !== true) return Response.json({ error: 'Bad request' }, { status: 400 })

  const caller = await resolveCaller(userId)
  if (!caller.ok) return caller.response

  const { error } = await caller.supabase
    .from('member_notifications')
    .update({ deleted_at: new Date().toISOString() })
    .eq('profile_id', caller.profileId)
    .is('deleted_at', null)

  if (error) return serverError('clear all', error, 'Could not clear notifications')
  return Response.json({ success: true })
}
