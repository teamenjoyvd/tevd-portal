'use server'

import { after } from 'next/server'
import { cookies, headers } from 'next/headers'
import { auth, currentUser } from '@clerk/nextjs/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/service'
import { consumeBpDeviceSlot, consumeCodeAttempt, consumeDeviceCodeAttempt, consumeRegistrationSlot } from '@/lib/rate-limit'
import { bpSeriesKey, resolveBpSession } from '@/lib/server/bp/session'
import { rememberEmailLanguage, siteLanguage } from '@/lib/server/email-language'
import { createZoomPort } from '@/lib/server/zoom/port'
import { claimFirstDevice, createDeviceCode, holdsDevice, moveDevice } from '@/lib/server/tickets/device'
import { deviceCookieName } from '@/lib/server/tickets/held'
import { getTicketFlow, onlineWindow, type AttendMode } from '@/lib/server/tickets/flow'
import { emailJoinLink, mayEmail, sendDeviceCodeEmail, sendJoinLinkEmail } from '@/lib/server/tickets/link-email'
import { AdminActionError, correctAdmissionEmail, revokeAdmission } from '@/lib/server/tickets/admin'
import { findPass, verifiedEmails, type TicketPass } from '@/lib/server/tickets/passes'
import { sendPassCopy } from '@/lib/server/tickets/pass-email'
import { MAX_TICKET_QUANTITY } from '@/lib/events/ticket-quantity'
import { resolveShareLink } from '@/lib/server/tickets/share'
import { claimLead, ownerShareToken, type ClaimedLead } from '@/lib/server/bp/links'
import { attachBpDevice, bpDevice, ensureBpDevice, logBpStep } from '@/lib/server/bp/journey'
import { switchAdmissionMode } from '@/lib/server/tickets/switch-mode'
import { placeFree, registerQuietly, rememberDevice } from '@/lib/server/tickets/free-registration'
import { healPendingAdmissions, MAX_ZOOM_ATTEMPTS, redeem, type TicketAdmission } from '@/lib/server/tickets/redeem'
import { admissionShareLink } from '@/lib/server/tickets/sharer'
import { interestWindowOpen } from '@/lib/server/tickets/interest'
import { notifySharerOfInterest } from '@/lib/notifications/share-events'

// Each exported function is a public endpoint: every argument is untrusted.

export type TicketError =
  | 'invalid_input' | 'rate_limited' | 'not_found' | 'void' | 'expired' | 'outside_window' | 'no_entries' | 'full'
  | 'duplicate_email' | 'cancelled' | 'not_covered' | 'not_ticketed' | 'not_ready' | 'other_device' | 'failed'
  | 'attempts_used' | 'zoom_failed'
type Fail = { ok: false; code: TicketError }
const fail = (code: TicketError): Fail => ({ ok: false, code })

/** Everyone joining one evening shares an event, so this bounds abuse, not a full house. */
const REGISTRATIONS_PER_HOUR = 300
/** Per share link: one link shared widely still can't flood an event. */
const REGISTRATIONS_PER_LINK_PER_HOUR = 30

const uuid = z.uuid()
const person = z.object({ name: z.string().trim().min(2).max(200), email: z.email().max(320) })

async function clientIp(): Promise<string> {
  const ip = ((await headers()).get('x-forwarded-for') ?? '').split(',')[0].trim()
  return ip === '' ? 'unknown' : ip
}

// ── Free registration ───────────────────────────────────────────────────────

/** eventId: the session /bp actually registered, which can differ from the one the page showed (2612-DEV-1042). */
export type RegisterResult = { ok: true; admissionId: string | null; ready: boolean; mode: AttendMode; eventId?: string } | Fail
export type RegisterInput = { eventId: string; name: string; email: string; shareToken?: string | null; mode?: AttendMode | null }

const registerInput = person.extend({
  eventId: uuid,
  shareToken: z.string().max(200).nullish(),
  mode: z.enum(['online', 'in_person']).nullish(),
})

export async function registerFree(input: RegisterInput): Promise<RegisterResult> {
  return registerOrRequest(input, 'register')
}

export type RequestResult = { ok: true; created: boolean } | Fail

/** 2612-DEV-926: a full event takes a request for a place; an admin lets people in. */
export async function requestPlace(input: RegisterInput): Promise<RequestResult> {
  const r = await registerOrRequest(input, 'request')
  return r.ok ? { ok: true, created: r.admissionId !== null } : r
}

/** 2612-DEV-1027: on /bp the person becomes a lead, and the owner's link is credited. */
type BpAttribution = { code: string | null; ip: string; userAgent: string; lead?: ClaimedLead }

async function registerOrRequest(input: RegisterInput, kind: 'register' | 'request', bp?: BpAttribution): Promise<RegisterResult> {
  const parsed = registerInput.safeParse(input)
  if (!parsed.success) return fail('invalid_input')
  const { eventId, shareToken } = parsed.data
  let { name, email } = parsed.data

  const supabase = createServiceClient()
  let shareLinkId: string | null
  try {
    shareLinkId = await resolveShareLink(supabase, eventId, shareToken)
  } catch (err) {
    console.error('[tickets] registerFree share', err instanceof Error ? err.name : 'error')
    return fail('failed')
  }
  // One share link gets its own, smaller budget, the same as the guest form's.
  const slot = shareLinkId === null
    ? { shareLinkId: null, eventId, windowMs: 60 * 60 * 1000, max: REGISTRATIONS_PER_HOUR }
    : { shareLinkId, eventId, windowMs: 60 * 60 * 1000, max: REGISTRATIONS_PER_LINK_PER_HOUR }
  if (!(await consumeRegistrationSlot(slot))) return fail('rate_limited')
  try {
    // A member registers as themself, whatever the request says.
    let profileId: string | null = null
    const { userId } = await auth()
    const user = userId ? await currentUser() : null
    const own = user === null ? undefined : verifiedEmails({
      emailAddresses: user.emailAddresses.filter((e) => e.id === user.primaryEmailAddressId),
    })[0]
    if (userId && own !== undefined) {
      const { data: profile, error } = await supabase.from('profiles').select('id, first_name, last_name').eq('clerk_id', userId).maybeSingle()
      if (error) throw error
      if (profile !== null) {
        profileId = profile.id
        email = own
        const full = `${profile.first_name ?? ''} ${profile.last_name ?? ''}`.trim()
        if (full !== '') name = full
      }
    }
    if (bp !== undefined) shareLinkId = await bpShareLink(supabase, eventId, bp, { email, name, profileId })
    // Before the place: its email is written in this language.
    await rememberEmailLanguage(supabase, email, await siteLanguage())
    return await placeFree(supabase, { eventId, name, email, profileId, mode: parsed.data.mode ?? null, shareLinkId, kind })
  } catch (err) {
    console.error('[tickets] registerFree', err instanceof Error ? err.name : 'error')
    return fail('failed')
  }
}

// ── /bp (ADR-024, 2612-DEV-1026) ────────────────────────────────────────────

/**
 * The lead's owner, first member wins (bp_claim_lead), and that member's link
 * for this Monday, so the usual registered and attended notices reach them.
 * Attribution never stops a registration: a failure is logged and the place is
 * taken with no link.
 */
async function bpShareLink(
  supabase: ReturnType<typeof createServiceClient>,
  eventId: string,
  bp: BpAttribution,
  who: { email: string; name: string; profileId: string | null },
): Promise<string | null> {
  try {
    bp.lead = await claimLead(supabase, { ...bp, ...who })
    if (bp.lead.ownerId === null) return null
    return await resolveShareLink(supabase, eventId, await ownerShareToken(supabase, bp.lead.ownerId, eventId))
  } catch (err) {
    console.error('[tickets] registerBp lead', err instanceof Error ? err.name : 'error')
    return null
  }
}

export type BpRegisterInput = { name: string; email: string; series?: string | null; code?: string | null }

/**
 * Registers for whatever Monday session /bp opens now, online, resolved here
 * and never taken from the browser. A few per hour per device; no per-link cap.
 */
export async function registerBp(input: BpRegisterInput): Promise<RegisterResult> {
  const h = await headers()
  const ip = await clientIp()
  const userAgent = h.get('user-agent') ?? ''
  const supabase = createServiceClient()
  let device = await bpDevice()
  const code = typeof input?.code === 'string' ? input.code : null
  // 2612-DEV-1028: every submission and its outcome goes in the journey log.
  const log = (step: 'submitted' | 'result' | 'zoom', eventId: string | null, more: { result?: string; error?: string; admissionId?: string | null } = {}) =>
    logBpStep(supabase, { step, eventId, ip, userAgent, device, code, ...more })

  const parsed = person.extend({ series: z.string().max(60).nullish(), code: z.string().max(20).nullish() }).safeParse(input)
  if (!parsed.success) {
    await log('result', null, { result: 'refused', error: 'invalid_input' })
    return fail('invalid_input')
  }
  let eventId: string
  try {
    const session = await resolveBpSession(supabase, bpSeriesKey(parsed.data.series))
    if (session === null) {
      await log('result', null, { result: 'refused', error: 'not_found' })
      return fail('not_found')
    }
    eventId = session.id
  } catch (err) {
    console.error('[tickets] registerBp session', err instanceof Error ? err.name : 'error')
    await log('result', null, { result: 'refused', error: 'failed' })
    return fail('failed')
  }
  await log('submitted', eventId)
  if (!(await consumeBpDeviceSlot({ ip, userAgent }))) {
    await log('result', eventId, { result: 'refused', error: 'rate_limited' })
    return fail('rate_limited')
  }
  // Before the place is taken: the registration queues after() work, and after
  // that Next no longer lets this action set the device cookie.
  device = await ensureBpDevice(supabase)
  const bp: BpAttribution = { code: parsed.data.code ?? null, ip, userAgent }
  const result = await registerOrRequest({ eventId, name: parsed.data.name, email: parsed.data.email, mode: 'online' }, 'register', bp)
  if (!result.ok) {
    await log('result', eventId, { result: 'refused', error: result.code })
    return result
  }
  const lead = bp.lead
  await log('result', eventId, {
    result: lead === undefined ? 'unknown' : lead.member ? 'member' : lead.fresh ? 'new' : 'returning',
    admissionId: result.admissionId,
  })
  if (result.admissionId !== null) await log('zoom', eventId, { result: result.ready ? 'ok' : 'pending', admissionId: result.admissionId })
  if (lead?.leadId) await attachBpDevice(supabase, lead.leadId, device, ip, userAgent)
  return { ...result, eventId }
}

// ── Join with code ──────────────────────────────────────────────────────────

export type CodeResult =
  | { ok: true; holderName: string; entriesLeft: number; holderAdmitted: boolean; admitted: { position: number; name: string }[] }
  | Fail

type Loaded = { supabase: ReturnType<typeof createServiceClient>; pass: TicketPass; endTime: string; online: TicketAdmission[]; entriesLeft: number }

/** Every use of a code goes through here, so every use spends an attempt. */
async function loadByCode(eventId: string, code: string): Promise<Loaded | Fail> {
  if (!uuid.safeParse(eventId).success || typeof code !== 'string' || !/^\s*[A-Za-z0-9]{8}\s*$/.test(code)) return fail('not_found')
  if (!(await consumeCodeAttempt({ ip: await clientIp(), code }))) return fail('rate_limited')
  const supabase = createServiceClient()
  const flow = await getTicketFlow(supabase, eventId)
  if (flow === null || flow.kind !== 'code') return fail('not_ticketed')
  if (flow.event.cancelled) return fail('cancelled')
  if (onlineWindow(flow.event) !== 'open') return fail('outside_window')
  const pass = await findPass(supabase, { code })
  if (pass === null) return fail('not_found')
  if (pass.status === 'void') return fail('void')

  const { data: rows, error } = await supabase
    .from('ticket_admissions')
    .select('*')
    .eq('pass_id', pass.id)
    .in('status', ['pending_zoom', 'active'])
    .order('created_at')
    .order('id')
  if (error) throw error
  return {
    supabase,
    pass,
    endTime: flow.event.end_time,
    online: rows.filter((r) => r.event_id === eventId && r.mode === 'online'),
    entriesLeft: pass.entries_total - rows.length,
  }
}

const isFail = (value: Loaded | Fail): value is Fail => 'ok' in value

export async function checkCode(input: { eventId: string; code: string }): Promise<CodeResult> {
  try {
    const loaded = await loadByCode(input.eventId, input.code)
    if (isFail(loaded)) return loaded
    const { supabase, pass, online } = loaded
    after(() =>
      healPendingAdmissions({ supabase, zoom: createZoomPort(supabase), onActive: emailJoinLink }, { passId: pass.id }).catch((err) =>
        console.error('[tickets] heal failed', err instanceof Error ? err.name : 'error'),
      ),
    )
    return {
      ok: true,
      holderName: pass.holder_name,
      entriesLeft: loaded.entriesLeft,
      holderAdmitted: online.some((r) => r.attendee_email?.toLowerCase() === pass.holder_email.toLowerCase()),
      // Positions, not ids: an id would let the code's holder claim a guest's device.
      admitted: online.map((r, position) => ({ position, name: r.attendee_name })),
    }
  } catch (err) {
    console.error('[tickets] checkCode', err instanceof Error ? err.name : 'error')
    return fail('failed')
  }
}

export type RedeemCodeResult = { ok: true; admissionId: string | null; ready: boolean; emailed: number } | Fail

const redeemSchema = z.object({
  includeHolder: z.boolean(),
  guests: z.array(person).max(20),
})

export async function redeemCode(input: {
  eventId: string
  code: string
  includeHolder: boolean
  guests: { name: string; email: string }[]
}): Promise<RedeemCodeResult> {
  const parsed = redeemSchema.safeParse(input)
  if (!parsed.success || (!parsed.data.includeHolder && parsed.data.guests.length === 0)) return fail('invalid_input')
  try {
    const loaded = await loadByCode(input.eventId, input.code)
    if (isFail(loaded)) return loaded
    const { supabase, pass } = loaded
    const attendees = [
      ...(parsed.data.includeHolder ? [{ name: pass.holder_name, email: pass.holder_email }] : []),
      ...parsed.data.guests,
    ]
    const result = await redeem(
      { supabase, zoom: createZoomPort(supabase) },
      { passId: pass.id, eventId: input.eventId, attendees, mode: 'online', admittedVia: 'code', actorId: null },
    )
    if (!result.ok) return fail(result.code)

    // Guests they bring are named by them; only the holder is known to be here.
    if (parsed.data.includeHolder) await rememberEmailLanguage(supabase, pass.holder_email, await siteLanguage())

    const isHolder = (r: TicketAdmission) => r.attendee_email?.toLowerCase() === pass.holder_email.toLowerCase()
    const holder = parsed.data.includeHolder ? result.admissions.find(isHolder) : undefined
    if (holder !== undefined) {
      const token = await claimFirstDevice(supabase, holder.id)
      if (token !== null) await rememberDevice(holder, loaded.endTime, token)
    }
    // Pending rows get their email from the healing job.
    const others = result.admissions.filter((r) => r !== holder && r.status === 'active')
    after(() => Promise.all(others.map(emailJoinLink)))
    return { ok: true, admissionId: holder?.id ?? null, ready: holder?.status === 'active', emailed: result.admissions.length - (holder ? 1 : 0) }
  } catch (err) {
    console.error('[tickets] redeemCode', err instanceof Error ? err.name : 'error')
    return fail('failed')
  }
}

// ── Join, and moving it to another device ───────────────────────────────────

async function loadAdmission(supabase: ReturnType<typeof createServiceClient>, admissionId: string) {
  const { data, error } = await supabase
    .from('ticket_admissions')
    .select('*, calendar_events!inner(end_time, tickets_cancelled_at, cancelled_at), ticket_passes!inner(status, ticket_products(kind))')
    .eq('id', admissionId)
    .eq('mode', 'online')
    .in('status', ['pending_zoom', 'active'])
    .maybeSingle()
  if (error) throw error
  return data
}

/** The browser goes straight to `url` (Zoom). A POST, so a mail client opening the link claims nothing. */
export async function joinAdmission(input: { admissionId: string }): Promise<{ ok: true; url: string } | Fail> {
  if (!uuid.safeParse(input.admissionId).success) return fail('not_found')
  try {
    const supabase = createServiceClient()
    const row = await loadAdmission(supabase, input.admissionId)
    if (row === null) return fail('not_found')
    if (row.ticket_passes.status === 'void') return fail('void')
    if (row.calendar_events.tickets_cancelled_at !== null || Boolean(row.calendar_events.cancelled_at)) return fail('cancelled')
    if (Date.now() >= Date.parse(row.calendar_events.end_time)) return fail('outside_window')

    if (!holdsDevice(row.device_token_hash, (await cookies()).get(deviceCookieName(row.id))?.value)) {
      const token = await claimFirstDevice(supabase, row.id)
      if (token !== null) await rememberDevice(row, row.calendar_events.end_time, token)
      // 2612-DEV-1020: a free place joins from any device with its link; the
      // first device still holds it (My place, Interested in joining). Zoom's
      // allow_multiple_devices: false still keeps it to one device at a time.
      else if (row.ticket_passes.ticket_products?.kind !== 'free_registration') return fail('other_device')
    }
    const active = row.status === 'active' ? row : await registerQuietly(supabase, row)
    if (active === null || active.zoom_join_link === null) return fail('not_ready')
    await stampJoinClick(supabase, row.id)
    return { ok: true, url: active.zoom_join_link }
  } catch (err) {
    console.error('[tickets] joinAdmission', err instanceof Error ? err.name : 'error')
    return fail('failed')
  }
}

/** ADR-022 stage 4: the first press of Join. A failed stamp never blocks the meeting. */
async function stampJoinClick(supabase: ReturnType<typeof createServiceClient>, admissionId: string) {
  const { error } = await supabase
    .from('ticket_admissions')
    .update({ join_clicked_at: new Date().toISOString() })
    .eq('id', admissionId)
    .is('join_clicked_at', null)
  if (error) console.error('[tickets] join click', error.code ?? 'error')
}

// ── Interested in joining (2607-DEV-593) ────────────────────────────────────

/**
 * The guest asks the member who invited them to get in touch about joining.
 * Joining needs ABO verification through a sponsor, so all the portal does is
 * tell the sharer. Only from the device that holds the place (its cookie lasts
 * until the event ends), only once the event has started, and only for a place
 * that came through a share link. join_interest_at is stamped once; the first
 * stamp emails the sharer, a repeat press just answers ok.
 */
export async function expressJoinInterest(input: { admissionId: string }): Promise<{ ok: true } | Fail> {
  if (!uuid.safeParse(input.admissionId).success) return fail('not_found')
  try {
    const supabase = createServiceClient()
    const { data: row, error } = await supabase
      .from('ticket_admissions')
      .select('id, pass_id, share_link_id, attendee_name, device_token_hash, calendar_events!inner(start_time, end_time, cancelled_at)')
      .eq('id', input.admissionId)
      .eq('status', 'active')
      .maybeSingle()
    if (error) throw error
    if (row === null) return fail('not_found')
    if (!holdsDevice(row.device_token_hash, (await cookies()).get(deviceCookieName(row.id))?.value)) return fail('other_device')
    if (Boolean(row.calendar_events.cancelled_at)) return fail('cancelled')
    if (!interestWindowOpen(row.calendar_events)) return fail('outside_window')
    const link = await admissionShareLink(supabase, row)
    if (link === null) return fail('not_found')
    const { data: stamped, error: stampError } = await supabase
      .from('ticket_admissions')
      .update({ join_interest_at: new Date().toISOString() })
      .eq('id', row.id)
      .is('join_interest_at', null)
      .select('id')
    if (stampError) throw stampError
    if ((stamped ?? []).length > 0) notifySharerOfInterest(link, row.attendee_name)
    return { ok: true }
  } catch (err) {
    console.error('[tickets] expressJoinInterest', err instanceof Error ? err.name : 'error')
    return fail('failed')
  }
}

async function sendCode(supabase: ReturnType<typeof createServiceClient>, row: TicketAdmission): Promise<{ ok: true } | Fail> {
  if (row.attendee_email === null) return fail('not_found')
  if (!(await mayEmail(row.attendee_email))) return fail('rate_limited')
  return (await sendDeviceCodeEmail(row, await createDeviceCode(supabase, row.id))) ? { ok: true } : fail('failed')
}

export async function requestDeviceCode(input: { admissionId: string }): Promise<{ ok: true } | Fail> {
  if (!uuid.safeParse(input.admissionId).success) return fail('not_found')
  try {
    const supabase = createServiceClient()
    const row = await loadAdmission(supabase, input.admissionId)
    return row === null ? fail('not_found') : await sendCode(supabase, row)
  } catch (err) {
    console.error('[tickets] requestDeviceCode', err instanceof Error ? err.name : 'error')
    return fail('failed')
  }
}

export async function confirmDeviceCode(input: { admissionId: string; code: string }): Promise<{ ok: true } | Fail> {
  if (!uuid.safeParse(input.admissionId).success || !/^\s*\d{6}\s*$/.test(String(input.code))) return fail('invalid_input')
  try {
    if (!(await consumeDeviceCodeAttempt(input.admissionId))) return fail('rate_limited')
    const supabase = createServiceClient()
    const row = await loadAdmission(supabase, input.admissionId)
    const token = row === null ? null : await moveDevice(supabase, row.id, input.code)
    if (row === null || token === null) return fail('not_found')
    await rememberDevice(row, row.calendar_events.end_time, token)
    return { ok: true }
  } catch (err) {
    console.error('[tickets] confirmDeviceCode', err instanceof Error ? err.name : 'error')
    return fail('failed')
  }
}

/** From the code screen: the person is named by position, and only their inbox gets the code. */
export async function requestDeviceCodeByPosition(input: { eventId: string; code: string; position: number }): Promise<{ ok: true } | Fail> {
  try {
    const loaded = await loadByCode(input.eventId, input.code)
    if (isFail(loaded)) return loaded
    const row = Number.isInteger(input.position) ? loaded.online[input.position] : undefined
    return row === undefined ? fail('not_found') : await sendCode(loaded.supabase, row)
  } catch (err) {
    console.error('[tickets] requestDeviceCodeByPosition', err instanceof Error ? err.name : 'error')
    return fail('failed')
  }
}

export async function confirmDeviceCodeByPosition(input: {
  eventId: string
  code: string
  position: number
  oneTimeCode: string
}): Promise<{ ok: true; admissionId: string } | Fail> {
  try {
    const loaded = await loadByCode(input.eventId, input.code)
    if (isFail(loaded)) return loaded
    const row = Number.isInteger(input.position) ? loaded.online[input.position] : undefined
    if (row === undefined) return fail('not_found')
    const result = await confirmDeviceCode({ admissionId: row.id, code: input.oneTimeCode })
    return result.ok ? { ok: true, admissionId: row.id } : result
  } catch (err) {
    console.error('[tickets] confirmDeviceCodeByPosition', err instanceof Error ? err.name : 'error')
    return fail('failed')
  }
}

// ── Lost code ───────────────────────────────────────────────────────────────

/** Always the same answer, at the same speed: the work runs after the response. */
export async function resendPasses(input: { email: string }): Promise<{ ok: true }> {
  const email = z.email().max(320).safeParse(input.email)
  if (!email.success) return { ok: true }
  const ip = await clientIp()
  after(async () => {
    try {
      if (!(await consumeCodeAttempt({ ip }))) return
      const supabase = createServiceClient()
      const { data: passes, error } = await supabase
        .from('ticket_passes')
        .select('*, ticket_products!inner(kind)')
        .ilike('holder_email', email.data.replace(/[\\%_]/g, '\\$&'))
        .eq('status', 'active')
        .gt('expires_at', new Date().toISOString())
        .neq('ticket_products.kind', 'free_registration')
        // A bulk buyer may hold every ticket of an order (2611-DEV-871). The
        // per-address cap of mayEmail (10 a day) still bounds what leaves.
        .limit(MAX_TICKET_QUANTITY)
      if (error) throw error
      for (const pass of passes) {
        if (!(await mayEmail(pass.holder_email))) return
        await sendPassCopy(supabase, pass)
      }
    } catch (err) {
      console.error('[tickets] resendPasses', err instanceof Error ? err.name : 'error')
    }
  })
  return { ok: true }
}

// ── The attendee's own place (2611-DEV-903) ─────────────────────────────────
// Only the device that holds a place (registered on it, or first pressed Join)
// may resend, correct or cancel it: the emailed link alone is not enough.

type MineResult = { ok: true; emailed?: boolean } | Fail

async function heldPlace(supabase: ReturnType<typeof createServiceClient>, admissionId: string) {
  const { data, error } = await supabase
    .from('ticket_admissions')
    .select('*, calendar_events!inner(start_time, end_time, cancelled_at, tickets_cancelled_at), ticket_passes!inner(status)')
    // 2612-DEV-1051: a refunded ticket's place can't be resent, corrected, moved or cancelled.
    .neq('ticket_passes.status', 'void')
    .eq('id', admissionId)
    .eq('mode', 'online')
    .in('status', ['pending_zoom', 'active'])
    .maybeSingle()
  if (error) throw error
  if (data === null) return null
  if (!holdsDevice(data.device_token_hash, (await cookies()).get(deviceCookieName(data.id))?.value)) return null
  return data
}

const SELF_ERRORS: Record<string, TicketError> = {
  started: 'outside_window',
  attempts_used: 'attempts_used',
  not_online: 'not_found',
  not_found: 'not_found',
  revoked: 'cancelled',
}

function selfFail(err: unknown, where: string): Fail {
  if (err instanceof AdminActionError) return fail(SELF_ERRORS[err.code] ?? 'failed')
  console.error(`[tickets] ${where}`, err instanceof Error ? err.name : 'error')
  return fail('failed')
}

export async function resendMyLink(input: { admissionId: string }): Promise<MineResult> {
  if (!uuid.safeParse(input.admissionId).success) return fail('not_found')
  try {
    const supabase = createServiceClient()
    const row = await heldPlace(supabase, input.admissionId)
    if (row === null || row.attendee_email === null) return fail('not_found')
    if (!(await mayEmail(row.attendee_email))) return fail('rate_limited')
    return { ok: true, emailed: await sendJoinLinkEmail(row) }
  } catch (err) {
    return selfFail(err, 'resendMyLink')
  }
}

export async function fixMyEmail(input: { admissionId: string; email: string }): Promise<MineResult> {
  const email = z.email().max(320).safeParse(String(input.email ?? '').trim().toLowerCase())
  if (!uuid.safeParse(input.admissionId).success || !email.success) return fail('invalid_input')
  try {
    const supabase = createServiceClient()
    const row = await heldPlace(supabase, input.admissionId)
    if (row === null) return fail('not_found')
    if (Date.now() >= Date.parse(row.calendar_events.start_time)) return fail('outside_window')
    if (!(await mayEmail(email.data))) return fail('rate_limited')
    const result = await correctAdmissionEmail(
      { supabase, zoom: createZoomPort(supabase), adminId: null },
      row.id,
      email.data,
      MAX_ZOOM_ATTEMPTS,
    )
    // Re-registering clears the device; this one asked, so it keeps the place.
    const token = await claimFirstDevice(supabase, row.id)
    if (token !== null) await rememberDevice(row, row.calendar_events.end_time, token)
    return { ok: true, emailed: result.registered }
  } catch (err) {
    return selfFail(err, 'fixMyEmail')
  }
}

export async function cancelMyPlace(input: { admissionId: string }): Promise<MineResult> {
  if (!uuid.safeParse(input.admissionId).success) return fail('not_found')
  try {
    const supabase = createServiceClient()
    const row = await heldPlace(supabase, input.admissionId)
    if (row === null) return fail('not_found')
    await revokeAdmission({ supabase, zoom: createZoomPort(supabase), adminId: null }, row.id)
    return { ok: true }
  } catch (err) {
    return selfFail(err, 'cancelMyPlace')
  }
}

// ── Switching between online and in person (2612-DEV-958) ──────────────────
// Online to in person: the device that holds the place, like the actions above.
// In person to online: a signed-in member's own place; a guest's in-person
// place has no page to hold it on yet.

export async function switchMyMode(input: { admissionId: string; to: AttendMode }): Promise<MineResult> {
  if (!uuid.safeParse(input.admissionId).success || (input.to !== 'online' && input.to !== 'in_person')) return fail('invalid_input')
  try {
    const supabase = createServiceClient()
    let row: TicketAdmission | null
    let email: string | null = null
    if (input.to === 'in_person') {
      row = await heldPlace(supabase, input.admissionId)
    } else {
      const own = await ownInPersonPlace(supabase, input.admissionId)
      row = own?.row ?? null
      email = own?.email ?? null
    }
    if (row === null) return fail('not_found')
    const result = await switchAdmissionMode({ supabase, zoom: createZoomPort(supabase) }, row, input.to, email)
    if (result.ok) return { ok: true }
    return fail(result.code === 'zoom_failed' ? 'zoom_failed' : result.code === 'invalid_input' ? 'not_found' : result.code)
  } catch (err) {
    return selfFail(err, 'switchMyMode')
  }
}

/** The signed-in member's in-person place, and their verified address for Zoom. */
async function ownInPersonPlace(supabase: ReturnType<typeof createServiceClient>, admissionId: string) {
  const { userId } = await auth()
  if (!userId) return null
  const user = await currentUser()
  const email = user === null ? undefined : verifiedEmails({
    emailAddresses: user.emailAddresses.filter((e) => e.id === user.primaryEmailAddressId),
  })[0]
  if (email === undefined) return null
  const { data: profile, error } = await supabase.from('profiles').select('id').eq('clerk_id', userId).maybeSingle()
  if (error) throw error
  if (profile === null) return null
  const { data, error: rowError } = await supabase
    .from('ticket_admissions')
    .select('*, ticket_passes!inner(holder_profile_id)')
    .eq('id', admissionId)
    .eq('ticket_passes.holder_profile_id', profile.id)
    .neq('ticket_passes.status', 'void')
    .eq('mode', 'in_person')
    .in('status', ['pending_zoom', 'active'])
    .maybeSingle()
  if (rowError) throw rowError
  if (data === null) return null
  // The joined pass only proved ownership; the extra field is harmless downstream.
  return { row: data as TicketAdmission, email }
}

