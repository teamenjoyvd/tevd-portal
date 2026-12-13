import { z } from 'zod'
import { adminCaller, respond } from '@/lib/server/tickets/admin'

const bodySchema = z.object({ before: z.iso.date() })

/**
 * POST: delete the anonymous journey steps (never joined to a lead) from
 * before a date. Nothing is deleted on a schedule: this is the only roll-off
 * (ADR-024, 2612-DEV-1028).
 */
export async function POST(req: Request) {
  const caller = await adminCaller()
  if (caller.response) return caller.response
  const body = bodySchema.safeParse(await req.json().catch(() => null))
  if (!body.success) return Response.json({ error: 'Invalid request', code: 'invalid_input' }, { status: 400 })
  return respond(async () => {
    const { count, error } = await caller.deps.supabase.from('bp_journey')
      .delete({ count: 'exact' }).is('lead_id', null).lt('visit_day', body.data.before)
    if (error) throw error
    return { deleted: count ?? 0 }
  })
}
