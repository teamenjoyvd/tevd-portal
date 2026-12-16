import { createHmac, timingSafeEqual } from 'crypto'
import { z } from 'zod'
import { after } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { notifyArrived } from '@/lib/server/tickets/sharer'
import { matchPresence } from '@/lib/server/zoom/presence'
import { onWebinarChange, type WebinarChange } from '@/lib/server/zoom/webinar-events'

const MAX_SKEW_S = 300

const urlValidation = z.object({
  event: z.literal('endpoint.url_validation'),
  payload: z.object({ plainToken: z.string().min(1).max(500) }),
})
const participantEvent = z.object({
  event: z.enum(['webinar.participant_joined', 'webinar.participant_left']),
  payload: z.object({
    object: z.object({
      // The webinar; with the time it names the Monday (2612-DEV-1047).
      id: z.union([z.string(), z.number()]).optional(),
      participant: z.object({
        registrant_id: z.string().optional(),
        email: z.string().optional(),
        join_time: z.string().optional(),
        leave_time: z.string().optional(),
      }),
    }),
  }),
})

// 2612-DEV-972: a webinar was created, changed or deleted in Zoom.
const webinarEvent = z.object({
  event: z.enum(['webinar.created', 'webinar.updated', 'webinar.deleted']),
  payload: z.object({ object: z.object({ id: z.union([z.string(), z.number()]) }) }),
})

const hmac = (secret: string, text: string) => createHmac('sha256', secret).update(text).digest('hex')

function signatureValid(secret: string, req: Request, raw: string): boolean {
  const timestamp = req.headers.get('x-zm-request-timestamp') ?? ''
  if (!/^\d+$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > MAX_SKEW_S) return false
  const expected = Buffer.from(`v0=${hmac(secret, `v0:${timestamp}:${raw}`)}`)
  const given = Buffer.from(req.headers.get('x-zm-signature') ?? '')
  return expected.length === given.length && timingSafeEqual(expected, given)
}

const validTime = (value: string | undefined): string | null =>
  value !== undefined && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : null

/**
 * Webinar changes (2612-DEV-972) and presence. Presence writes are conditional, so a redelivery changes nothing
 * and no dedupe table is needed.
 */
export async function POST(req: Request) {
  const secret = process.env.ZOOM_WEBHOOK_SECRET_TOKEN
  if (!secret) return Response.json({ error: 'Not configured' }, { status: 503 })

  const raw = await req.text()
  if (!signatureValid(secret, req, raw)) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return Response.json({ error: 'Invalid body' }, { status: 400 })
  }

  const validation = urlValidation.safeParse(body)
  if (validation.success) {
    const { plainToken } = validation.data.payload
    return Response.json({ plainToken, encryptedToken: hmac(secret, plainToken) })
  }

  const webinar = webinarEvent.safeParse(body)
  if (webinar.success) {
    const id = String(webinar.data.payload.object.id)
    const change = webinar.data.event.slice('webinar.'.length) as WebinarChange
    // Zoom wants an answer within seconds; the Zoom calls happen afterwards.
    // A failure is logged; the daily check (zoom-import-sessions) catches up.
    if (/^\d{9,12}$/.test(id)) {
      after(async () => {
        try {
          await onWebinarChange(createServiceClient(), id, change)
        } catch (err) {
          console.error('[zoom] webinar event', change, id, err instanceof Error ? err.name : 'error')
        }
      })
    }
    return Response.json({ ok: true })
  }

  const parsed = participantEvent.safeParse(body)
  if (!parsed.success) return Response.json({ ok: true })
  const { event, payload } = parsed.data
  const { registrant_id, email, join_time, leave_time } = payload.object.participant
  const joining = event === 'webinar.participant_joined'
  const at = validTime(joining ? join_time : leave_time)
  if (at === null) return Response.json({ ok: true })

  const supabase = createServiceClient()
  let ids: string[]
  try {
    const match = await matchPresence(supabase, {
      webinarId: payload.object.id === undefined ? null : String(payload.object.id),
      registrantId: registrant_id || null,
      email: email || null,
      at,
    })
    ids = match.ids
    // 2612-DEV-1047: no joins were ever recorded; this line says which part of the payload matched. No personal data.
    console.info('[zoom] presence', event, { webinar: payload.object.id !== undefined, registrant: Boolean(registrant_id), email: Boolean(email), by: match.by, places: ids.length })
  } catch {
    return Response.json({ error: 'Retry' }, { status: 500 })
  }
  if (ids.length === 0) return Response.json({ ok: true })

  if (joining) {
    const first = await supabase
      .from('ticket_admissions')
      .update({ attended_online_at: at })
      .in('id', ids)
      .is('attended_online_at', null)
      .select('share_link_id, pass_id, attendee_name')
    // Back inside: an earlier departure no longer counts towards the grace period.
    const back = await supabase
      .from('ticket_admissions')
      .update({ zoom_left_at: null })
      .in('id', ids)
      .lte('zoom_left_at', at)
    if (first.error || back.error) return Response.json({ error: 'Retry' }, { status: 500 })
    // Only the first join stamps a row, so the sharer hears once (ADR-022).
    const arrived = first.data ?? []
    if (arrived.length > 0) after(() => notifyArrived(supabase, arrived, 'online'))
  } else {
    const { error } = await supabase
      .from('ticket_admissions')
      .update({ zoom_left_at: at })
      .in('id', ids)
      .eq('status', 'active')
      .is('zoom_left_at', null)
    if (error) return Response.json({ error: 'Retry' }, { status: 500 })
  }
  return Response.json({ ok: true })
}
