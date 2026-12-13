import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/service'
import { BP_PAGE_STEPS, bpDevice, logBpStep } from '@/lib/server/bp/journey'

/**
 * 2612-DEV-1028 (ADR-024): the /bp page's steps for the journey log. Public and
 * always 204. Only the page's script calls it, so link previews don't count.
 * Before registration the step is keyed by the daily visitor hash; after, by
 * the device cookie set at registration. The step comes in the query, never a
 * body: a tab closed while a body is still arriving aborts the request mid-read.
 * One database call per step: bp_log_step applies the per-IP flood limit itself
 * (two awaited calls per beacon left the dev server failing later renders).
 */
const bodySchema = z.object({
  step: z.enum(BP_PAGE_STEPS),
  event: z.uuid().nullish(),
  code: z.string().regex(/^[a-z0-9]{8}$/).nullish(),
  // A kind, never a message: messages can carry what someone typed.
  error: z.string().regex(/^[a-z_]{1,40}$/).nullish(),
})

const done = () => new Response(null, { status: 204 })

export async function POST(req: Request) {
  const q = new URL(req.url).searchParams
  const body = bodySchema.safeParse({
    step: q.get('step'), event: q.get('event'), code: q.get('code'), error: q.get('error'),
  })
  if (!body.success) return done()
  const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown'
  const userAgent = req.headers.get('user-agent') ?? ''
  const device = await bpDevice()
  const { step, event, code, error } = body.data
  await logBpStep(createServiceClient(), {
    step, eventId: event ?? null, ip, userAgent,
    device, code: code ?? null, error: step === 'page_error' ? (error ?? 'error') : null,
  })
  return done()
}
