import { cookies } from 'next/headers'
import type { createServiceClient } from '@/lib/supabase/service'

type ServiceClient = ReturnType<typeof createServiceClient>

/**
 * ADR-024 (2612-DEV-1028): the /bp journey log. Steps from the page come
 * through POST /api/bp/step; the registration logs its own. Emails, reminders,
 * Join, time in the meeting and minutes are read from where they are already
 * kept, never copied here.
 */
export const BP_STEPS = ['opened', 'form_started', 'submitted', 'result', 'zoom', 'join_pressed', 'page_error'] as const
export type BpStep = (typeof BP_STEPS)[number]
/** Steps a browser may report; the rest only the server writes. */
export const BP_PAGE_STEPS = ['opened', 'form_started', 'join_pressed', 'page_error'] as const

export const BP_DEVICE_COOKIE = 'tevd_bp_device'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** The device id from the cookie set at registration, or null. */
export async function bpDevice(): Promise<string | null> {
  const value = (await cookies()).get(BP_DEVICE_COOKIE)?.value
  return value !== undefined && UUID.test(value) ? value : null
}

export type StepInput = {
  step: BpStep
  eventId?: string | null
  ip: string
  userAgent: string
  device?: string | null
  code?: string | null
  result?: string | null
  error?: string | null
  admissionId?: string | null
}

/** Logging never stops what it logs: a failure is reported by name and dropped. */
export async function logBpStep(supabase: ServiceClient, s: StepInput): Promise<void> {
  const { error } = await supabase.rpc('bp_log_step', {
    p_step: s.step,
    p_event: s.eventId ?? null,
    p_ip: s.ip,
    p_user_agent: s.userAgent,
    p_device: s.device ?? null,
    p_code: s.code ?? null,
    p_result: s.result ?? null,
    p_error: s.error ?? null,
    p_admission: s.admissionId ?? null,
  })
  if (error) console.error('[bp] step not logged', error.code)
}

/**
 * At registration, before the place is taken: the device this browser keeps in
 * a long-lived cookie, as the note under the form says (no consent banner,
 * ADR-024: it is needed for one-tap registration). A cookie naming no known
 * device gets a new one. The cookie is set here, first, because the
 * registration queues after() work, and once that runs Next no longer lets the
 * action change cookies.
 */
export async function ensureBpDevice(supabase: ServiceClient): Promise<string | null> {
  const known = await bpDevice()
  if (known !== null) {
    const { data } = await supabase.from('bp_devices').select('id').eq('id', known).maybeSingle()
    if (data !== null) return known
  }
  const { data, error } = await supabase.from('bp_devices').insert({}).select('id').single()
  if (error || data === null) {
    console.error('[bp] device not made', error?.code ?? 'no id')
    return null
  }
  try {
    ;(await cookies()).set(BP_DEVICE_COOKIE, data.id, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 400 * 24 * 60 * 60,
    })
  } catch (err) {
    console.error('[bp] device cookie not set', err instanceof Error ? err.name : 'error')
  }
  return data.id
}

/** After registration: the device and the day's anonymous steps from it are tied to the lead. */
export async function attachBpDevice(supabase: ServiceClient, leadId: string, device: string | null, ip: string, userAgent: string): Promise<void> {
  const { error } = await supabase.rpc('bp_attach_device', {
    p_lead: leadId, p_device: device, p_ip: ip, p_user_agent: userAgent,
  })
  if (error) console.error('[bp] device not attached', error.code)
}
