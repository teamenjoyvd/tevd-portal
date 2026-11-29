import { z } from 'zod'
import { AdminActionError, adminAction, adminCaller, cancelPreview, cancelSession, respond } from '@/lib/server/tickets/admin'

/** Up to 100 Zoom calls. */
export const maxDuration = 60

/**
 * Cancel session goes through the one cancel action (2611-DEV-827): the event
 * becomes cancelled, and the finalisation job tells everyone. The ticket
 * consequences run here, now, so the door and Zoom stop at once; the job
 * then sees tickets_cancelled_at and does not repeat them.
 */
export const POST = adminAction(z.object({}), async (deps, id) => {
  const { data: outcome, error } = await deps.supabase.rpc('cancel_event', { p_event_id: id, p_source: 'tickets' })
  if (error) throw error
  if (outcome === 'not_found') throw new AdminActionError('not_found', 404)
  if (outcome === 'deleted') return { deleted: true, zoomFailed: 0 }
  return cancelSession(deps, id)
})

/** What cancelling would do. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const caller = await adminCaller()
  if (caller.response) return caller.response
  const id = z.uuid().safeParse((await params).id)
  if (!id.success) return Response.json({ error: 'Invalid request', code: 'invalid_input' }, { status: 400 })
  return respond(() => cancelPreview(caller.deps, id.data))
}
