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
 * At registration: ties the day's anonymous steps from this device to the
 * lead and keeps the device in a long-lived cookie, as the note under the form
 * says. No consent banner (ADR-024): it is needed for one-tap registration.
 */
export async function attachBpDevice(supabase: ServiceClient, leadId: string, ip: string, userAgent: string): Promise<void> {
  const { data, error } = await supabase.rpc('bp_attach_device', {
    p_lead: leadId, p_device: await bpDevice(), p_ip: ip, p_user_agent: userAgent,
  })
  if (error || typeof data !== 'string') {
    console.error('[bp] device not attached', error?.code ?? 'no id')
    return
  }
  try {
    ;(await cookies()).set(BP_DEVICE_COOKIE, data, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 400 * 24 * 60 * 60,
    })
  } catch (err) {
    // The browser left before the answer (a closed tab): the place stands, the device is not remembered.
    console.error('[bp] device cookie not set', err instanceof Error ? err.name : 'error')
  }
}
