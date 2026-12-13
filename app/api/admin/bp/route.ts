import { z } from 'zod'
import { adminCaller, respond } from '@/lib/server/tickets/admin'
import { bpOverview, bpSessionReport } from '@/lib/server/bp/admin'

/** GET: the Mondays and owners; with ?event=<id>, that Monday's funnel and failures (2612-DEV-1028). */
export async function GET(req: Request) {
  const caller = await adminCaller()
  if (caller.response) return caller.response
  const event = new URL(req.url).searchParams.get('event')
  if (event !== null && !z.uuid().safeParse(event).success) return Response.json({ error: 'Invalid request' }, { status: 400 })
  return respond(async () => ({
    ...(await bpOverview(caller.deps.supabase)),
    report: event === null ? null : await bpSessionReport(caller.deps.supabase, event),
  }))
}
