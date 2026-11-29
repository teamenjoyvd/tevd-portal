import { auth } from '@clerk/nextjs/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getCallerContext } from '@/lib/supabase/guards'
import { listEventAttention } from '@/lib/server/event-attention'

/** The admin calendar's Needs attention list (2611-DEV-829). */
export async function GET() {
  const { userId } = await auth()
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const supabase = createServiceClient()
  const ctx = await getCallerContext(userId, supabase, 'admin')
  if (ctx.guard) return ctx.guard

  try {
    return Response.json(await listEventAttention(supabase))
  } catch (err) {
    console.error('[calendar-attention]', err instanceof Error ? err.message : 'error')
    return Response.json({ error: 'Could not load the list' }, { status: 500 })
  }
}
