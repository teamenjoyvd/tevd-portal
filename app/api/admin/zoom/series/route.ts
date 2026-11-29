import { auth } from '@clerk/nextjs/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/service'
import { getCallerContext } from '@/lib/supabase/guards'
import { isZoomConfigured, listUpcomingWebinars, ZoomError } from '@/lib/server/zoom/client'
import { importSeries } from '@/lib/server/zoom/sessions'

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

export type ZoomSeriesOption = { key: string; label: string }
export type ZoomWebinarOption = {
  id: string
  topic: string
  /** 5 one-off, 9 recurring with fixed times; other types cannot be linked. */
  type: number
  start_time: string | null
  /** Already linked: its series key, or '' for a linked one-off. Null when not linked. */
  linked: string | null
}

/**
 * Every series key with a product or a linked event. The label is the newest
 * linked event's title: the series is named in Zoom, not in code (2611-DEV-859).
 */
async function seriesOptions(supabase: ServiceClient): Promise<ZoomSeriesOption[]> {
  const [products, events] = await Promise.all([
    supabase.from('ticket_products').select('series_key').not('series_key', 'is', null),
    supabase
      .from('calendar_events')
      .select('series_key, title')
      .not('series_key', 'is', null)
      .order('start_time', { ascending: false }),
  ])
  if (products.error) throw products.error
  if (events.error) throw events.error
  const labels = new Map<string, string>()
  for (const e of events.data) if (e.series_key !== null && !labels.has(e.series_key)) labels.set(e.series_key, e.title)
  const keys = new Set([...products.data.flatMap((p) => (p.series_key === null ? [] : [p.series_key])), ...labels.keys()])
  return [...keys].sort().map((key) => ({ key, label: labels.get(key) ?? key }))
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

/** Links a Zoom webinar, one-off or series. Reads Zoom, never writes to it. */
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
    })
    if (!result.ok) return Response.json({ error: 'Cannot link this webinar', code: result.code }, { status: 409 })
    return Response.json(result)
  } catch (err) {
    if (err instanceof ZoomError) {
      const code = err.status === 403 ? 'not_allowed' : err.status === 404 ? 'not_found' : 'zoom_error'
      return Response.json({ error: 'Zoom refused the request', code }, { status: 502 })
    }
    console.error('[POST /api/admin/zoom/series]', err instanceof Error ? err.name : 'error')
    return Response.json({ error: 'Could not link the series' }, { status: 500 })
  }
}
