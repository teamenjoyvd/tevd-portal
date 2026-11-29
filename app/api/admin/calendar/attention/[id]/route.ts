import { auth } from '@clerk/nextjs/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/service'
import { getCallerContext } from '@/lib/supabase/guards'
import { markRestoredHandled, retryFinalisation } from '@/lib/server/event-attention'

const Body = z.object({ action: z.enum(['retry', 'handled']) })

/** Resolve one Needs attention item (2611-DEV-829). 409 when it no longer applies. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { userId } = await auth()
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const supabase = createServiceClient()
  const ctx = await getCallerContext(userId, supabase, 'admin')
  if (ctx.guard) return ctx.guard

  const id = z.uuid().safeParse((await params).id)
  const body = Body.safeParse(await req.json().catch(() => null))
  if (!id.success || !body.success) return Response.json({ error: 'Invalid request' }, { status: 400 })

  try {
    const done = body.data.action === 'retry'
      ? await retryFinalisation(supabase, id.data)
      : await markRestoredHandled(supabase, id.data)
    if (!done) return Response.json({ error: 'Nothing to do', code: 'not_applicable' }, { status: 409 })
    return Response.json({ ok: true })
  } catch (err) {
    console.error('[calendar-attention]', err instanceof Error ? err.message : 'error')
    return Response.json({ error: 'Could not update the event' }, { status: 500 })
  }
}
