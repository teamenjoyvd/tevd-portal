import { auth } from '@clerk/nextjs/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getCallerContext } from '@/lib/supabase/guards'

/**
 * Undo a cancellation (2611-DEV-827). Before the finalisation job runs, nobody
 * was told and nothing else changed. After it, the event is live again but the
 * notices went out and the ticket consequences stand.
 */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const { userId } = await auth()
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const supabase = createServiceClient()
  const ctx = await getCallerContext(userId, supabase, 'admin')
  if (ctx.guard) return ctx.guard

  const { data: outcome, error } = await supabase.rpc('restore_event', { p_event_id: id })
  if (error) return Response.json({ error: error.message }, { status: 500 })
  if (outcome === 'not_found') return Response.json({ error: 'Event not found' }, { status: 404 })
  if (outcome === 'not_cancelled') return Response.json({ error: 'Event is not cancelled', code: 'not_cancelled' }, { status: 409 })
  return Response.json({ outcome })
}
