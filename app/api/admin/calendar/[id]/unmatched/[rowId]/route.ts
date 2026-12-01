import { auth } from '@clerk/nextjs/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/service'
import { getCallerContext } from '@/lib/supabase/guards'

const bodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('attach'), admissionId: z.string().uuid() }),
  z.object({ action: z.literal('walk_in') }),
  z.object({ action: z.literal('ignore') }),
])

/**
 * An admin's decision on one unmatched Zoom participant (2612-DEV-936):
 * attach the minutes to a person's admission, count a walk-in, or ignore.
 * Once only; resolve_unmatched_participant holds the rules.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string; rowId: string }> }) {
  const { id, rowId } = await params
  const { userId } = await auth()
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const supabase = createServiceClient()
  const ctx = await getCallerContext(userId, supabase, 'admin')
  if (ctx.guard) return ctx.guard

  const parsed = bodySchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: 'Invalid body' }, { status: 400 })

  // The row must belong to the event in the URL.
  const { data: row, error: rowError } = await supabase
    .from('zoom_unmatched_participants')
    .select('id')
    .eq('id', rowId)
    .eq('event_id', id)
    .maybeSingle()
  if (rowError) return Response.json({ error: 'Could not save' }, { status: 500 })
  if (row === null) return Response.json({ error: 'Not found' }, { status: 404 })

  const { data: outcome, error } = await supabase.rpc('resolve_unmatched_participant', {
    p_id: rowId,
    p_action: parsed.data.action,
    p_admission_id: parsed.data.action === 'attach' ? parsed.data.admissionId : null,
    p_actor: ctx.profile.id,
  })
  if (error) return Response.json({ error: 'Could not save' }, { status: 500 })
  if (outcome === 'not_found') return Response.json({ error: 'Not found' }, { status: 404 })
  if (outcome === 'already_resolved') return Response.json({ error: 'Already decided', code: outcome }, { status: 409 })
  if (outcome === 'wrong_event') return Response.json({ error: 'That place is not for this event', code: outcome }, { status: 409 })
  return Response.json({ outcome })
}
