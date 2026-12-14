import { adminCaller, respond } from '@/lib/server/tickets/admin'
import { bpLeads } from '@/lib/server/bp/admin'

/** GET ?q=: the /bp leads, newest seen first (2612-DEV-1028). */
export async function GET(req: Request) {
  const caller = await adminCaller()
  if (caller.response) return caller.response
  const q = (new URL(req.url).searchParams.get('q') ?? '').slice(0, 100)
  return respond(async () => ({ leads: await bpLeads(caller.deps.supabase, q || null) }))
}
