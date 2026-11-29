import { auth } from '@clerk/nextjs/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/service'
import { getCallerContext } from '@/lib/supabase/guards'
import { getEventPrice, MAX_PRICE_CENTS, setEventPrice } from '@/lib/server/tickets/price'

/** 2611-DEV-860 (ADR-020): an event's price exception. Admin only. */
const bodySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('paid'), price_cents: z.number().int().min(1).max(MAX_PRICE_CENTS) }),
  z.object({ kind: z.literal('free') }),
])

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const notFound = () => Response.json({ error: 'Event not found' }, { status: 404 })

async function admin() {
  const { userId } = await auth()
  if (!userId) return { guard: Response.json({ error: 'Unauthorized' }, { status: 401 }), supabase: null, profileId: null }
  const supabase = createServiceClient()
  const ctx = await getCallerContext(userId, supabase, 'admin')
  return ctx.guard
    ? { guard: ctx.guard, supabase: null, profileId: null }
    : { guard: null, supabase, profileId: ctx.profile.id }
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const { guard, supabase } = await admin()
  if (guard) return guard
  if (!UUID.test(id)) return notFound()
  const price = await getEventPrice(supabase, id)
  if (price === null) return notFound()
  return Response.json(price)
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const { guard, supabase, profileId } = await admin()
  if (guard) return guard
  if (!UUID.test(id)) return notFound()
  const body = bodySchema.safeParse(await req.json().catch(() => null))
  if (!body.success) return Response.json({ error: 'Invalid request', code: 'invalid_input' }, { status: 400 })

  try {
    const result = await setEventPrice(supabase, id, body.data, profileId)
    if (!result.ok) {
      return result.code === 'not_found'
        ? notFound()
        : Response.json({ error: 'This event’s price cannot be changed here', code: result.code }, { status: 409 })
    }
    return Response.json(result.price)
  } catch (err) {
    console.error('[PATCH /api/admin/calendar/[id]/price]', err instanceof Error ? err.name : 'error')
    return Response.json({ error: 'Could not change the price' }, { status: 500 })
  }
}
