import { after } from 'next/server'
import { cookies } from 'next/headers'
import type { createServiceClient } from '@/lib/supabase/service'
import { createZoomPort } from '@/lib/server/zoom/port'
import { notifySharerOfRegistration } from '@/lib/notifications/share-events'
import { ticketErrorCode } from './errors'
import { claimFirstDevice } from './device'
import { deviceCookieName } from './held'
import { getTicketFlow, type AttendMode } from './flow'
import { emailJoinLink } from './link-email'
import { withFreshCodes } from './passes'
import { registerWithZoom, type TicketAdmission } from './redeem'
import type { TicketError } from '@/lib/actions/tickets'
import { admissionReturnNth } from '@/lib/server/bp/returns'

type ServiceClient = ReturnType<typeof createServiceClient>

export type FreePlaceResult =
  | { ok: true; admissionId: string | null; ready: boolean; mode: AttendMode }
  | { ok: false; code: TicketError }

export type FreePlaceInput = {
  eventId: string
  name: string
  email: string | null
  /** A signed-in member: the place is theirs, found again by profile. */
  profileId: string | null
  /** null: the event's preferred way to attend. */
  mode: AttendMode | null
  shareLinkId: string | null
  /** 'request': a full event takes a request (status waitlisted); an admin lets people in. */
  kind: 'register' | 'request'
}

/** The device that registered holds the place: pressing Join there needs no code. */
export async function rememberDevice(row: { id: string; event_id: string }, endTime: string, token: string) {
  ;(await cookies()).set(deviceCookieName(row.id), token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: `/events/${row.event_id}`,
    expires: new Date(endTime),
  })
}

/** Zoom registration that never throws: a failure leaves the place pending for the healing job. */
export async function registerQuietly(supabase: ServiceClient, row: TicketAdmission) {
  try {
    return await registerWithZoom({ supabase, zoom: createZoomPort(supabase) }, row)
  } catch (err) {
    console.error('[tickets] left pending', row.id, err instanceof Error ? err.name : 'error')
    return null
  }
}

/**
 * 2612-DEV-926: every free registration, from the register form or a member's
 * one tap, goes through here. The caller has checked who is asking and spent the
 * rate limit. Throws only on unexpected errors.
 */
export async function placeFree(supabase: ServiceClient, input: FreePlaceInput): Promise<FreePlaceResult> {
  const { eventId, name, email, profileId, kind } = input
  const flow = await getTicketFlow(supabase, eventId)
  if (flow === null || flow.kind !== 'free') return { ok: false, code: 'not_ticketed' }
  if (flow.event.cancelled) return { ok: false, code: 'cancelled' }
  const mode = input.mode ?? flow.event.modes[0]
  if (!flow.event.modes.includes(mode)) return { ok: false, code: 'invalid_input' }
  // Zoom ties a registrant to an address, so an online place needs one.
  if (mode === 'online' && (email ?? '').trim() === '') return { ok: false, code: 'invalid_input' }

  // A member never credits their own link.
  let shareLinkId = input.shareLinkId
  if (shareLinkId !== null && profileId !== null) {
    const { data, error } = await supabase.from('event_share_links').select('profile_id').eq('id', shareLinkId).maybeSingle()
    if (error) throw error
    if (data?.profile_id === profileId) shareLinkId = null
  }

  const { data, error } = await withFreshCodes(({ unlockCode, qrToken }) =>
    kind === 'request'
      ? supabase.rpc('request_free_place', {
          p_event_id: eventId,
          p_name: name,
          p_email: email as string,
          p_profile_id: profileId as string,
          p_mode: mode,
          p_unlock_code: unlockCode,
          p_qr_token: qrToken,
        })
      : supabase.rpc('register_free_admission', {
          p_event_id: eventId,
          p_name: name,
          // Generated types drop SQL nullability; NULL is valid here.
          p_email: email as string,
          p_profile_id: profileId as string,
          p_mode: mode,
          p_admitted_via: 'registration',
          p_actor: null as unknown as string,
          p_unlock_code: unlockCode,
          p_qr_token: qrToken,
        }),
  )
  if (error) return { ok: false, code: ticketErrorCode(error) ?? 'failed' }
  const { created, admission } = data as unknown as { created: boolean; admission: TicketAdmission }
  if (shareLinkId !== null) await creditShare(supabase, admission.id, shareLinkId, created, name)

  // A request waits for an admin; nothing to send yet.
  if (kind === 'request' || admission.status === 'waitlisted') {
    return { ok: true, admissionId: created ? admission.id : null, ready: false, mode: admission.mode as AttendMode }
  }

  // 2612-DEV-1022: a free online place is shown again on screen, like a
  // member's. Free events are lead generation, Join works from any device for
  // a free place (2612-DEV-1020), and Zoom still allows one device at a time.
  if (!created && profileId === null && admission.mode === 'online' && (await isFreePass(supabase, admission.pass_id))) {
    const token = await claimFirstDevice(supabase, admission.id)
    if (token !== null) await rememberDevice(admission, flow.event.end_time, token)
    return { ok: true, admissionId: admission.id, ready: admission.status === 'active', mode: 'online' }
  }
  // Otherwise someone who only typed the address gets nothing on screen: the link goes to its inbox.
  // A member asking again is the same person, so they see their place.
  if (!created && profileId === null) {
    await emailJoinLink(admission)
    return { ok: true, admissionId: null, ready: false, mode: admission.mode as AttendMode }
  }
  if (!created) {
    return { ok: true, admissionId: admission.id, ready: admission.status === 'active', mode: admission.mode as AttendMode }
  }
  // No Zoom behind it (a meeting URL, or in person): active at once.
  const active = admission.status === 'active' ? admission : await registerQuietly(supabase, admission)
  const token = await claimFirstDevice(supabase, admission.id)
  if (token !== null) await rememberDevice(admission, flow.event.end_time, token)
  // A pending row gets its email from the healing job.
  if (active !== null) after(() => emailJoinLink(active))
  return { ok: true, admissionId: admission.id, ready: active !== null, mode }
}

/** A place from a free_registration product, not a paid or code pass on the same event. */
async function isFreePass(supabase: ServiceClient, passId: string): Promise<boolean> {
  const { data, error } = await supabase.from('ticket_passes').select('ticket_products(kind)').eq('id', passId).maybeSingle()
  if (error) throw error
  return data?.ticket_products?.kind === 'free_registration'
}

/**
 * First touch wins: a link credits an admission only if none has yet. A share
 * that credits nobody must never fail the registration, so errors are logged.
 * Opens are counted by the register page's beacon (2612-DEV-921), so the old
 * click counter is no longer bumped here.
 */
/** 2612-DEV-1029: a return in the event's series, for the sharer's email; never blocks it. */
async function returnNth(supabase: ServiceClient, admissionId: string): Promise<number | null> {
  try {
    return await admissionReturnNth(supabase, admissionId)
  } catch (err) {
    console.error('[tickets] return count', err instanceof Error ? err.name : 'error')
    return null
  }
}

async function creditShare(supabase: ServiceClient, admissionId: string, shareLinkId: string, created: boolean, name: string) {
  try {
    const { data, error } = await supabase
      .from('ticket_admissions')
      .update({ share_link_id: shareLinkId })
      .eq('id', admissionId)
      .is('share_link_id', null)
      .select('id')
    if (error) throw error
    if (!created || data.length === 0) return
    notifySharerOfRegistration(shareLinkId, name, await returnNth(supabase, admissionId))
  } catch (err) {
    console.error('[tickets] share credit', err instanceof Error ? err.name : 'error')
  }
}
