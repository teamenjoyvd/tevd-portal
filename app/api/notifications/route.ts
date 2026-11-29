import { auth } from '@clerk/nextjs/server'
import { createServiceClient } from '@/lib/supabase/service'
import { ServerTiming } from '@/lib/server-timing'

export async function GET(_req: Request) {
  // Segments in the Server-Timing header (2608-DEV-763).
  const t = new ServerTiming()
  return t.apply(await list(t))
}

async function list(t: ServerTiming): Promise<Response> {
  const { userId } = await t.time('auth', () => auth())
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  const supabase = createServiceClient()
  const { data: profile } = await t.time('profile', () =>
    supabase.from('profiles').select('id').eq('clerk_id', userId).single())
  if (!profile) return Response.json({ error: 'Profile not found' }, { status: 404 })

  const { data, error } = await t.time('notifications', () => supabase
    .from('member_notifications')
    .select('*')
    .eq('profile_id', profile.id)
    .is('deleted_at', null)
    .order('created_at', { ascending: false }))

  if (error) return Response.json({ error: error.message }, { status: 500 })
  return Response.json(data)
}

export async function DELETE(req: Request) {
  const { userId } = await auth()
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json().catch(() => ({}))
  if (!body.all) return Response.json({ error: 'Bad request' }, { status: 400 })

  const supabase = createServiceClient()
  const { data: profile } = await supabase
    .from('profiles').select('id').eq('clerk_id', userId).single()
  if (!profile) return Response.json({ error: 'Profile not found' }, { status: 404 })

  const { error } = await supabase
    .from('member_notifications')
    .update({ deleted_at: new Date().toISOString() })
    .eq('profile_id', profile.id)
    .is('deleted_at', null)

  if (error) return Response.json({ error: error.message }, { status: 500 })
  return Response.json({ success: true })
}
