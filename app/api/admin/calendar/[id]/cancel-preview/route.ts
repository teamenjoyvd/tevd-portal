import { auth } from '@clerk/nextjs/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getCallerContext } from '@/lib/supabase/guards'
import { cancelAudience } from '@/lib/server/event-cancellations'

/** What the delete button would do, for the confirm dialog (2611-DEV-827). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const { userId } = await auth()
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const supabase = createServiceClient()
  const ctx = await getCallerContext(userId, supabase, 'admin')
  if (ctx.guard) return ctx.guard

  try {
    const audience = await cancelAudience(supabase, id)
    if (audience === null) return Response.json({ error: 'Event not found' }, { status: 404 })
    return Response.json(audience)
  } catch (err) {
    console.error('[cancel-preview]', err instanceof Error ? err.message : 'error')
    return Response.json({ error: 'Could not read the event' }, { status: 500 })
  }
}
