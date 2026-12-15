import { auth } from '@clerk/nextjs/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/service'
import { getCallerContext } from '@/lib/supabase/guards'
import { isZoomConfigured, listUpcomingWebinars, ZoomError } from '@/lib/server/zoom/client'
import { importSeries } from '@/lib/server/zoom/sessions'
import { markImported } from '@/lib/server/zoom/discovery'
import { seriesOptions, type SeriesOption } from '@/lib/server/events/series'

type ServiceClient = ReturnType<typeof createServiceClient>

/** A series key is a short slug; a new one may be typed, and linking prices it (ADR-020). */
const SERIES_KEY = /^[a-z0-9][a-z0-9-]{1,29}$/

const bodySchema = z.object({
  // Null for a one-off webinar; importSeries refuses a recurring one without it.
  series_key: z.string().regex(SERIES_KEY).nullable(),
  zoom_id: z.string().transform((v) => v.replace(/\s/g, '')).pipe(z.string().regex(/^\d{9,12}$/)),
  event_type: z.enum(['in-person', 'online', 'hybrid']),
  in_person_capacity: z.number().int().min(0).max(100_000).nullable(),
  online_capacity: z.number().int().min(0).max(100).nullable(),
})

export type ZoomSeriesOption = SeriesOption
export type ZoomWebinarOption = {
  id: string
  topic: string
  /** 5 one-off, 9 recurring with fixed times; other types cannot be linked. */
  type: number
  start_time: string | null
  /** Already linked: its series key, or '' for a linked one-off. Null when not linked. */
  linked: string | null
}

async function webinarOptions(supabase: ServiceClient): Promise<ZoomWebinarOption[]> {
  const webinars = await listUpcomingWebinars()
  if (webinars.length === 0) return []
  const { data, error } = await supabase
    .from('calendar_events')
    .select('zoom_event_ref, series_key')
    .in('zoom_event_ref', webinars.map((w) => w.id))
  if (error) throw error
  const linked = new Map(data.map((row) => [row.zoom_event_ref, row.series_key ?? '']))
  return webinars.map((w) => ({
    id: w.id,
    topic: w.topic,
    type: w.type,
    start_time: w.start_time ?? null,
    linked: linked.get(w.id) ?? null,
  }))
}

async function admin() {
  const { userId } = await auth()
  if (!userId) return { guard: Response.json({ error: 'Unauthorized' }, { status: 401 }), supabase: null }
  const supabase = createServiceClient()
  const ctx = await getCallerContext(userId, supabase, 'admin')
  return ctx.guard ? { guard: ctx.guard, supabase: null } : { guard: null, supabase }
}

export async function GET() {
  const { guard, supabase } = await admin()
  if (guard) return guard
  const configured = isZoomConfigured()
  const series = await seriesOptions(supabase)
  if (!configured) return Response.json({ configured, series, webinars: [], webinars_error: null })

  // Listing needs its own Zoom scope. Without it the form falls back to typing the id.
  try {
    return Response.json({ configured, series, webinars: await webinarOptions(supabase), webinars_error: null })
  } catch (err) {
    if (!(err instanceof ZoomError)) throw err
    console.error('[GET /api/admin/zoom/series] list failed', err.name)
    return Response.json({ configured, series, webinars: [], webinars_error: 'zoom_error' })
  }
}

/** Links a Zoom webinar, one-off or series. Sets its registration settings in Zoom first if needed (2612-DEV-976). */
export async function POST(req: Request) {
  const { guard, supabase } = await admin()
  if (guard) return guard
  if (!isZoomConfigured()) return Response.json({ error: 'Zoom is not configured', code: 'not_configured' }, { status: 503 })

  const body = bodySchema.safeParse(await req.json().catch(() => null))
  if (!body.success) return Response.json({ error: 'Invalid request', code: 'invalid_input' }, { status: 400 })

  try {
    const result = await importSeries(supabase, {
      eventRef: body.data.zoom_id,
      seriesKey: body.data.series_key,
      eventType: body.data.event_type,
      inPersonCapacity: body.data.in_person_capacity,
      onlineCapacity: body.data.online_capacity,
    }, { fixSettings: true })
    if (!result.ok) return Response.json({ error: 'Cannot link this webinar', code: result.code }, { status: 409 })
    // 2612-DEV-917: it leaves Needs attention now, not at the next discovery run.
    // The link already worked, so a failure here only waits for that run.
    await markImported(supabase, body.data.zoom_id).catch((err) =>
      console.error('[POST /api/admin/zoom/series] mark imported', err instanceof Error ? err.name : 'error'))
    return Response.json(result)
  } catch (err) {
    if (err instanceof ZoomError) {
      // 2612-DEV-1044: Zoom's status and code, so a refused link can be read from the log.
      console.error('[POST /api/admin/zoom/series] Zoom refused', err.name, err.zoomCode ?? 'no code')
      const code = err.status === 403 ? 'not_allowed' : err.status === 404 ? 'not_found' : 'zoom_error'
      return Response.json({ error: 'Zoom refused the request', code }, { status: 502 })
    }
    console.error('[POST /api/admin/zoom/series]', err instanceof Error ? err.name : 'error')
    return Response.json({ error: 'Could not link the series' }, { status: 500 })
  }
}
