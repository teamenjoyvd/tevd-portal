import { auth } from '@clerk/nextjs/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getCallerContext } from '@/lib/supabase/guards'
import { issueComplimentaryPass } from '@/lib/server/tickets/passes'
import { ticketErrorCode } from '@/lib/server/tickets/errors'
import { resolveCompProduct, type CompTarget } from '@/lib/server/tickets/comp-targets'

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MAX_ENTRIES = 100
const SERIES_KEY = /^[a-z0-9][a-z0-9-]{1,29}$/

type Input = { target: CompTarget; name: string; email: string; entries: number; expiresAt: string }

function parseBody(body: unknown): Input | null {
  if (typeof body !== 'object' || body === null) return null
  const { event_id, series_key, name, email, entries, expires_at } = body as Record<string, unknown>
  // 2611-DEV-869: the pass is for an event or a series; the server finds the product.
  let target: CompTarget
  if (typeof event_id === 'string' && UUID.test(event_id) && series_key === undefined) target = { eventId: event_id }
  else if (typeof series_key === 'string' && SERIES_KEY.test(series_key) && event_id === undefined) target = { seriesKey: series_key }
  else return null
  if (typeof name !== 'string' || name.trim() === '' || name.length > 200) return null
  if (typeof email !== 'string' || email.length > 320 || !EMAIL.test(email.trim())) return null
  if (typeof entries !== 'number' || !Number.isInteger(entries) || entries < 1 || entries > MAX_ENTRIES) return null
  if (typeof expires_at !== 'string') return null
  const expiry = Date.parse(expires_at)
  if (Number.isNaN(expiry) || expiry <= Date.now()) return null
  return {
    target,
    name: name.trim(),
    email: email.trim(),
    entries,
    expiresAt: new Date(expiry).toISOString(),
  }
}

export async function POST(req: Request) {
  const { userId } = await auth()
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const supabase = createServiceClient()
  const ctx = await getCallerContext(userId, supabase, 'admin')
  if (ctx.guard) return ctx.guard

  const input = parseBody(await req.json().catch(() => null))
  if (input === null) return Response.json({ error: 'Invalid request', code: 'invalid_input' }, { status: 400 })

  const productId = await resolveCompProduct(supabase, input.target)
  if (productId === null) return Response.json({ error: 'Nothing to issue a pass for', code: 'not_found' }, { status: 404 })

  const { name, email, entries, expiresAt } = input
  const { data, error } = await issueComplimentaryPass(supabase, { productId, name, email, entries, expiresAt, actorId: ctx.profile.id })
  if (error || data === null) {
    const code = ticketErrorCode(error)
    if (code !== null) {
      return Response.json({ error: 'Could not issue the pass', code }, { status: code === 'not_found' ? 404 : 400 })
    }
    console.error('[POST /api/admin/tickets/complimentary]', error?.code)
    return Response.json({ error: 'Could not issue the pass' }, { status: 500 })
  }
  // qr_token stays on the server: the QR image is the only way out for it (#776).
  return Response.json(
    {
      id: data.id,
      unlock_code: data.unlock_code,
      holder_name: data.holder_name,
      entries_total: data.entries_total,
      expires_at: data.expires_at,
    },
    { status: 201 },
  )
}
