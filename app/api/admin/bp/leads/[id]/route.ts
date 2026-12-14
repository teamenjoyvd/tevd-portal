import { z } from 'zod'
import { AdminActionError, adminCaller, respond } from '@/lib/server/tickets/admin'
import { bpLeadTimeline } from '@/lib/server/bp/admin'

type Context = { params: Promise<{ id: string }> }

async function leadId(ctx: Context) {
  const id = z.uuid().safeParse((await ctx.params).id)
  return id.success ? id.data : null
}

/** GET: one person's timeline (2612-DEV-1028). */
export async function GET(_req: Request, ctx: Context) {
  const caller = await adminCaller()
  if (caller.response) return caller.response
  const id = await leadId(ctx)
  if (id === null) return Response.json({ error: 'Invalid request' }, { status: 400 })
  return respond(async () => {
    const found = await bpLeadTimeline(caller.deps.supabase, id)
    if (found === null) throw new AdminActionError('not_found', 404)
    return found
  })
}

/** DELETE: purge the person's lead, who invited them, their devices and their whole journey log. */
export async function DELETE(_req: Request, ctx: Context) {
  const caller = await adminCaller()
  if (caller.response) return caller.response
  const id = await leadId(ctx)
  if (id === null) return Response.json({ error: 'Invalid request' }, { status: 400 })
  return respond(async () => {
    const { error } = await caller.deps.supabase.from('leads').delete().eq('id', id)
    if (error) throw error
    return { ok: true }
  })
}
