import { auth } from '@clerk/nextjs/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/service'
import { getCallerContext } from '@/lib/supabase/guards'
import { isZoomConfigured, ZoomError } from '@/lib/server/zoom/client'
import { discoverWebinars, setIgnored } from '@/lib/server/zoom/discovery'

const bodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('check') }),
  z.object({ action: z.enum(['ignore', 'unignore']), webinar_id: z.string().regex(/^\d{9,12}$/) }),
])

/**
 * 2612-DEV-917: "Check Zoom now" runs discovery; Ignore hides a webinar from
 * Needs attention. Reads Zoom, never writes to it, and imports nothing.
 */
export async function POST(req: Request) {
  const { userId } = await auth()
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const supabase = createServiceClient()
  const ctx = await getCallerContext(userId, supabase, 'admin')
  if (ctx.guard) return ctx.guard

  const body = bodySchema.safeParse(await req.json().catch(() => null))
  if (!body.success) return Response.json({ error: 'Invalid request', code: 'invalid_input' }, { status: 400 })

  if (body.data.action !== 'check') {
    const changed = await setIgnored(supabase, body.data.webinar_id, body.data.action === 'ignore')
    return changed ? Response.json({ ok: true }) : Response.json({ error: 'Not found', code: 'not_found' }, { status: 404 })
  }

  if (!isZoomConfigured()) return Response.json({ error: 'Zoom is not configured', code: 'not_configured' }, { status: 503 })
  try {
    return Response.json(await discoverWebinars(supabase))
  } catch (err) {
    if (err instanceof ZoomError) return Response.json({ error: 'Zoom refused the request', code: 'zoom_error' }, { status: 502 })
    console.error('[POST /api/admin/zoom/discoveries]', err instanceof Error ? err.name : 'error')
    return Response.json({ error: 'Could not check Zoom' }, { status: 500 })
  }
}
