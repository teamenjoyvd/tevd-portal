import { auth, clerkClient } from '@clerk/nextjs/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/service'
import { getCallerContext } from '@/lib/supabase/guards'
import { createZoomPort } from '@/lib/server/zoom/port'
import { copyEmailLanguage } from '@/lib/server/email-language'
import type { Database, Json } from '@/types/supabase'
import { ticketErrorCode } from './errors'
import { emailJoinLink } from './link-email'
import { sendPassEmail } from './pass-email'
import { verifiedEmails, withFreshCodes, type TicketPass } from './passes'
import { registerClaimed, registerWithZoom, type TicketAdmission } from './redeem'
import type { ZoomPort } from './zoom-port'

type ServiceClient = ReturnType<typeof createServiceClient>
export type AdminDeps = { supabase: ServiceClient; zoom: ZoomPort; adminId: string }
/** The event-cancellations job (2611-DEV-826) acts with no admin: its audit rows have no actor. */
export type SessionDeps = Omit<AdminDeps, 'adminId'> & { adminId: string | null }

/** Zoom allows 3 registrations per person per session per day; self-service stops at 2. */
export const ADMIN_ZOOM_ATTEMPTS = 3

/** Longer than one registration can take at the Zoom client's timeouts. */
const RUNNING_MS = 2 * 60_000

/** A refusal staff can act on. */
export class AdminActionError extends Error {
  constructor(readonly code: string, readonly status = 409) {
    super(code)
  }
}

export async function adminCaller() {
  const { userId } = await auth()
  if (!userId) return { response: Response.json({ error: 'Unauthorized' }, { status: 401 }) } as const
  const supabase = createServiceClient()
  const ctx = await getCallerContext(userId, supabase, 'admin')
  if (ctx.guard) return { response: ctx.guard } as const
  const deps: AdminDeps = { supabase, zoom: createZoomPort(supabase), adminId: ctx.profile.id }
  return { response: null, deps } as const
}

type Context = { params: Promise<{ id: string }> }

/** One POST route: admin only, checks id and body, maps refusals. */
export function adminAction<T>(schema: z.ZodType<T>, run: (deps: AdminDeps, id: string, body: T) => Promise<object>) {
  return async (req: Request, { params }: Context): Promise<Response> => {
    const caller = await adminCaller()
    if (caller.response) return caller.response
    const id = z.uuid().safeParse((await params).id)
    const body = schema.safeParse(await req.json().catch(() => ({})))
    if (!id.success || !body.success) {
      return Response.json({ error: 'Invalid request', code: 'invalid_input' }, { status: 400 })
    }
    return respond(() => run(caller.deps, id.data, body.data))
  }
}

export async function respond(run: () => Promise<object>): Promise<Response> {
  try {
    return Response.json(await run())
  } catch (err) {
    if (err instanceof AdminActionError) return Response.json({ error: 'Refused', code: err.code }, { status: err.status })
    const code = ticketErrorCode(err as { code?: string })
    if (code !== null) return Response.json({ error: 'Refused', code }, { status: code === 'not_found' ? 404 : 409 })
    // By name only: messages can carry a person's details.
    console.error('[admin tickets]', err instanceof Error ? err.name : 'error')
    return Response.json({ error: 'Action failed' }, { status: 500 })
  }
}

async function audit(
  { supabase, adminId }: SessionDeps,
  action: string,
  target: { pass_id?: string; admission_id?: string },
  before: Json,
  after: Json,
) {
  const { error } = await supabase.from('ticket_audit').insert({ actor_profile_id: adminId, action, ...target, before, after })
  if (error) throw error
}

// ── Passes ─────────────────────────────────────────────────────────────────

async function activePass(supabase: ServiceClient, id: string): Promise<TicketPass> {
  const { data, error } = await supabase.from('ticket_passes').select('*').eq('id', id).maybeSingle()
  if (error) throw error
  if (data === null) throw new AdminActionError('not_found', 404)
  if (data.status === 'void') throw new AdminActionError('void')
  return data
}

type PassPatch = Database['public']['Tables']['ticket_passes']['Update']

/** Only while still active, so a pass voided meanwhile stays untouched. */
async function updatePass(supabase: ServiceClient, id: string, patch: PassPatch): Promise<void> {
  const { data, error } = await supabase
    .from('ticket_passes')
    .update(patch)
    .eq('id', id)
    .eq('status', 'active')
    .select('id')
    .maybeSingle()
  if (error) throw error
  if (data === null) throw new AdminActionError('void')
}

const UNSENT = { email_attempts: 0, email_sent_at: null, email_claimed_at: null }

/** The change stands even when the email does not leave; staff are told. */
async function trySend(supabase: ServiceClient, passId: string): Promise<boolean> {
  try {
    return await sendPassEmail(supabase, passId)
  } catch (err) {
    console.error('[admin tickets] email failed', passId, err instanceof Error ? err.name : 'error')
    return false
  }
}

export async function resendPass(deps: AdminDeps, id: string) {
  const pass = await activePass(deps.supabase, id)
  // A walk-in may have no email.
  if (pass.holder_email === '') throw new AdminActionError('no_email')
  await updatePass(deps.supabase, id, UNSENT)
  await audit(
    deps,
    'resend_email',
    { pass_id: id },
    { email_attempts: pass.email_attempts, email_sent_at: pass.email_sent_at },
    { email_attempts: 0, email_sent_at: null },
  )
  return { emailed: await trySend(deps.supabase, id) }
}

export async function correctPassEmail(deps: AdminDeps, id: string, email: string) {
  const pass = await activePass(deps.supabase, id)
  const keep = pass.holder_profile_id !== null && (await ownsEmail(deps.supabase, pass.holder_profile_id, email))
  const profileId = keep ? pass.holder_profile_id : null
  await updatePass(deps.supabase, id, { ...UNSENT, holder_email: email, holder_profile_id: profileId })
  await copyEmailLanguage(deps.supabase, pass.holder_email, email)
  await audit(
    deps,
    'correct_email',
    { pass_id: id },
    { holder_email: pass.holder_email, holder_profile_id: pass.holder_profile_id },
    { holder_email: email, holder_profile_id: profileId },
  )
  return { emailed: await trySend(deps.supabase, id) }
}

/**
 * 2611-DEV-871: a mistyped name on a bulk ticket. Admissions already made keep
 * the name they were made with; the email is not sent again.
 */
export async function renamePass(deps: AdminDeps, id: string, name: string) {
  const pass = await activePass(deps.supabase, id)
  await updatePass(deps.supabase, id, { holder_name: name })
  await audit(deps, 'rename_pass', { pass_id: id }, { holder_name: pass.holder_name }, { holder_name: name })
  return {}
}

async function ownsEmail(supabase: ServiceClient, profileId: string, email: string): Promise<boolean> {
  const { data, error } = await supabase.from('profiles').select('clerk_id').eq('id', profileId).maybeSingle()
  if (error) throw error
  if (!data?.clerk_id) return false
  const clerk = await clerkClient()
  return verifiedEmails(await clerk.users.getUser(data.clerk_id)).includes(email.toLowerCase())
}

export async function extendPass(deps: AdminDeps, id: string, expiresAt: string) {
  const pass = await activePass(deps.supabase, id)
  if (Date.parse(expiresAt) <= Date.parse(pass.expires_at)) throw new AdminActionError('not_later', 400)
  await updatePass(deps.supabase, id, { expires_at: expiresAt })
  await audit(deps, 'extend_expiry', { pass_id: id }, { expires_at: pass.expires_at }, { expires_at: expiresAt })
  return {}
}

/** Codes are passwords, so the audit keeps only their last two characters. */
const masked = (code: string) => `******${code.slice(-2)}`

export async function reissuePass(deps: AdminDeps, id: string) {
  const pass = await activePass(deps.supabase, id)
  const { data, error } = await withFreshCodes<TicketPass>(({ unlockCode, qrToken }) =>
    deps.supabase
      .from('ticket_passes')
      .update({ ...UNSENT, unlock_code: unlockCode, qr_token: qrToken })
      .eq('id', id)
      .eq('status', 'active')
      .select()
      .maybeSingle(),
  )
  if (error) throw error
  if (data === null) throw new AdminActionError('void')
  await audit(
    deps,
    'reissue_code',
    { pass_id: id },
    { unlock_code: masked(pass.unlock_code) },
    { unlock_code: masked(data.unlock_code) },
  )
  return { emailed: data.holder_email !== '' && (await trySend(deps.supabase, id)) }
}

export async function voidPass(deps: AdminDeps, id: string, reason: string) {
  await activePass(deps.supabase, id)
  await updatePass(deps.supabase, id, { status: 'void', void_reason: reason })
  await audit(deps, 'void_pass', { pass_id: id }, { status: 'active' }, { status: 'void', void_reason: reason })
  return {}
}

// ── Admissions ─────────────────────────────────────────────────────────────

async function admissionById(supabase: ServiceClient, id: string): Promise<TicketAdmission> {
  const { data, error } = await supabase.from('ticket_admissions').select('*').eq('id', id).maybeSingle()
  if (error) throw error
  if (data === null) throw new AdminActionError('not_found', 404)
  return data
}

/**
 * A revoked row that still has `zoom_ref` is still registered in Zoom: that is
 * what the retry button works on. Returns false when Zoom refused.
 */
async function cancelInZoom(
  { supabase, zoom }: SessionDeps,
  row: Pick<TicketAdmission, 'id' | 'event_id' | 'zoom_ref'>,
): Promise<boolean> {
  if (row.zoom_ref === null) return true
  try {
    await zoom.cancel({ eventId: row.event_id, ref: row.zoom_ref })
  } catch (err) {
    console.error('[admin tickets] Zoom cancel failed', row.id, err instanceof Error ? err.name : 'error')
    return false
  }
  const { error } = await supabase
    .from('ticket_admissions')
    .update({ zoom_ref: null })
    .eq('id', row.id)
    .eq('zoom_ref', row.zoom_ref)
  if (error) throw error
  return true
}

const CANCEL_BATCH = 5

/** How many are still registered in Zoom. The portal's own link dies in any case. */
async function cancelAllInZoom(deps: SessionDeps, rows: TicketAdmission[]): Promise<number> {
  const online = rows.filter((r) => r.mode === 'online')
  if (online.length > 0) {
    const { error } = await deps.supabase
      .from('ticket_admissions')
      .update({ zoom_join_link: null, device_token_hash: null })
      .in('id', online.map((r) => r.id))
    if (error) throw error
  }
  let failed = 0
  for (let i = 0; i < online.length; i += CANCEL_BATCH) {
    const done = await Promise.all(online.slice(i, i + CANCEL_BATCH).map((r) => cancelInZoom(deps, r)))
    failed += done.filter((ok) => !ok).length
  }
  return failed
}

export async function revokeAdmission(deps: SessionDeps, id: string) {
  const row = await admissionById(deps.supabase, id)
  const { data, error } = await deps.supabase
    .from('ticket_admissions')
    // 2611-DEV-906: when and by whom; an attendee ending their own place has no actor.
    .update({ status: 'revoked', zoom_join_link: null, device_token_hash: null, cancelled_at: new Date().toISOString(), cancelled_by: deps.adminId })
    .eq('id', id)
    // 2612-DEV-926: a request for a place is declined the same way.
    .in('status', ['pending_zoom', 'active', 'waitlisted'])
    .select()
    .maybeSingle()
  if (error) throw error
  if (data === null) throw new AdminActionError('revoked')
  await audit(deps, 'revoke_admission', { admission_id: id }, { status: row.status }, { status: 'revoked' })
  return { zoomCancelled: await cancelInZoom(deps, data), online: data.mode === 'online' }
}

export async function retryZoomCancel(deps: AdminDeps, id: string) {
  const row = await admissionById(deps.supabase, id)
  if (row.status !== 'revoked' || row.zoom_ref === null) throw new AdminActionError('nothing_to_cancel')
  const ok = await cancelInZoom(deps, row)
  await audit(deps, 'retry_zoom_cancel', { admission_id: id }, { registered_in_zoom: true }, { registered_in_zoom: !ok })
  if (!ok) throw new AdminActionError('zoom_failed', 502)
  return {}
}

/** Same row, so no extra entry. The old device loses the link with the old name. */
export async function renameAdmission(deps: AdminDeps, id: string, name: string) {
  return reRegisterAdmission(deps, id, { attendee_name: name }, 'rename_admission', ADMIN_ZOOM_ATTEMPTS)
}

/**
 * 2611-DEV-903: a mistyped address. Zoom ties a registrant to its email, so the
 * place is cancelled in Zoom and registered again under the new one; the link
 * goes to the new address. Staff or the attendee themself (deps.adminId null).
 */
export async function correctAdmissionEmail(deps: SessionDeps, id: string, email: string, maxAttempts = ADMIN_ZOOM_ATTEMPTS) {
  return reRegisterAdmission(deps, id, { attendee_email: email }, 'correct_admission_email', maxAttempts)
}

type Reregistration = { attendee_name: string } | { attendee_email: string }

async function reRegisterAdmission(deps: SessionDeps, id: string, patch: Reregistration, action: string, maxAttempts: number) {
  const { supabase } = deps
  const row = await admissionById(supabase, id)
  if (row.mode !== 'online' || row.status === 'revoked') throw new AdminActionError('not_online')
  if (row.zoom_attempts >= maxAttempts) throw new AdminActionError('attempts_used')
  // A running attempt would finish under the old name.
  if (
    row.status === 'pending_zoom' &&
    row.zoom_attempted_at !== null &&
    Date.parse(row.zoom_attempted_at) > Date.now() - RUNNING_MS
  ) {
    throw new AdminActionError('busy')
  }
  const { data: event, error: eventError } = await supabase
    .from('calendar_events')
    .select('start_time')
    .eq('id', row.event_id)
    .maybeSingle()
  if (eventError) throw eventError
  if (event === null || Date.now() >= Date.parse(event.start_time)) throw new AdminActionError('started')

  // Takes the attempt and the row in one step: healing and Join cannot interleave.
  const { data: claimed, error } = await supabase
    .from('ticket_admissions')
    .update({
      ...patch,
      status: 'pending_zoom',
      zoom_join_link: null,
      zoom_attempts: row.zoom_attempts + 1,
      zoom_attempted_at: new Date().toISOString(),
      device_token_hash: null,
      device_claimed_at: null,
    })
    .eq('id', id)
    .eq('status', row.status)
    .eq('zoom_attempts', row.zoom_attempts)
    .select()
    .maybeSingle()
  if (error) throw error
  if (claimed === null) throw new AdminActionError('busy')
  if ('attendee_email' in patch && row.attendee_email !== null) await copyEmailLanguage(supabase, row.attendee_email, patch.attendee_email)

  if (!(await cancelInZoom(deps, claimed))) {
    const { error: undoError } = await supabase
      .from('ticket_admissions')
      .update({
        ...('attendee_name' in patch ? { attendee_name: row.attendee_name } : { attendee_email: row.attendee_email }),
        status: row.status,
        zoom_join_link: row.zoom_join_link,
        zoom_attempts: row.zoom_attempts,
        zoom_attempted_at: row.zoom_attempted_at,
        device_token_hash: row.device_token_hash,
        device_claimed_at: row.device_claimed_at,
      })
      .eq('id', id)
      .eq('status', 'pending_zoom')
      .eq('zoom_attempts', claimed.zoom_attempts)
    if (undoError) throw undoError
    throw new AdminActionError('zoom_failed', 502)
  }

  const before = 'attendee_name' in patch ? { attendee_name: row.attendee_name } : { attendee_email: row.attendee_email }
  await audit(deps, action, { admission_id: id }, before, patch)
  const active = await registerClaimed(deps, claimed)
  if (active !== null) await emailJoinLink(active)
  return { registered: active !== null }
}

export async function retryAdmission(deps: AdminDeps, id: string) {
  const row = await admissionById(deps.supabase, id)
  if (row.status !== 'pending_zoom') throw new AdminActionError('not_pending')
  if (row.zoom_attempts >= ADMIN_ZOOM_ATTEMPTS) throw new AdminActionError('attempts_used')
  const active = await registerWithZoom(deps, row, ADMIN_ZOOM_ATTEMPTS)
  const now = await admissionById(deps.supabase, id)
  // Nothing was claimed: another attempt is running.
  if (active === null && now.zoom_attempts === row.zoom_attempts) throw new AdminActionError('busy')
  await audit(
    deps,
    'retry_admission',
    { admission_id: id },
    { status: row.status, zoom_attempts: row.zoom_attempts },
    { status: now.status, zoom_attempts: now.zoom_attempts },
  )
  if (active !== null) await emailJoinLink(active)
  return { registered: active !== null }
}

/**
 * 2612-DEV-926: lets in someone who asked for a place on a full event. The
 * admin is the capacity rule here (canvas answer 1). Online with Zoom then
 * registers like any place; everything else is active at once. Either way the
 * person gets the usual email.
 */
export async function admitWaitlisted(deps: AdminDeps, id: string) {
  const row = await admissionById(deps.supabase, id)
  if (row.status !== 'waitlisted') throw new AdminActionError('not_waiting')
  const { data, error } = await deps.supabase.rpc('admit_waitlisted', { p_admission_id: id, p_actor: deps.adminId })
  if (error) throw error
  const admitted = data as unknown as TicketAdmission | null
  if (admitted === null || admitted.id === null) throw new AdminActionError('not_waiting')
  await audit(deps, 'admit_waitlisted', { admission_id: id }, { status: 'waitlisted' }, { status: admitted.status })
  const active = admitted.status === 'active' ? admitted : await registerWithZoom(deps, admitted, ADMIN_ZOOM_ATTEMPTS)
  if (active !== null) await emailJoinLink(active)
  return { admitted: true, registered: active !== null }
}

// ── Session and person ─────────────────────────────────────────────────────

async function sessionById(supabase: ServiceClient, id: string) {
  const { data, error } = await supabase
    .from('calendar_events')
    .select('id, start_time, end_time, series_key, tickets_cancelled_at')
    .eq('id', id)
    .maybeSingle()
  if (error) throw error
  if (data === null) throw new AdminActionError('not_found', 404)
  return data
}

/** What the confirmation shows. Same rule as `cancel_ticketed_session`. */
export async function cancelPreview(deps: AdminDeps, id: string) {
  const event = await sessionById(deps.supabase, id)
  const { count: admissions, error } = await deps.supabase
    .from('ticket_admissions')
    .select('id', { count: 'exact', head: true })
    .eq('event_id', id)
    .in('status', ['pending_zoom', 'active'])
  if (error) throw error
  let passes = 0
  if (event.series_key !== null) {
    const { count, error: passError } = await deps.supabase
      .from('ticket_passes')
      .select('id, ticket_products!inner(series_key, validity_days)', { count: 'exact', head: true })
      .eq('ticket_products.series_key', event.series_key)
      .not('ticket_products.validity_days', 'is', null)
      .eq('status', 'active')
      .gt('expires_at', event.start_time)
      .lt('created_at', event.end_time)
    if (passError) throw passError
    passes = count ?? 0
  }
  return { passes, admissions: admissions ?? 0 }
}

export async function cancelSession(deps: SessionDeps, id: string) {
  const event = await sessionById(deps.supabase, id)
  if (event.tickets_cancelled_at !== null) throw new AdminActionError('cancelled')
  const { data, error } = await deps.supabase.rpc('cancel_ticketed_session', { p_event_id: id, p_actor: deps.adminId })
  if (error) throw error
  await audit(
    deps,
    'cancel_session',
    {},
    { event_id: id, cancelled: false },
    { event_id: id, cancelled: true, revoked: data.length },
  )
  return { zoomFailed: await cancelAllInZoom(deps, data) }
}

/** The SQL function writes its own audit rows, without personal data. */
export async function anonymisePerson(deps: AdminDeps, email: string) {
  const { data, error } = await deps.supabase.rpc('anonymise_ticket_holder', { p_email: email, p_actor: deps.adminId })
  if (error) throw error
  await scrubDeliveryLog(deps, email)
  await dropUnmatched(deps, email)
  await dropLead(deps, email)
  await dropLanguage(deps, email)
  return { zoomFailed: await cancelAllInZoom(deps, data) }
}

/** 2612-DEV-1027: the person's lead goes, with who invited them and its owner history. */
async function dropLead(deps: AdminDeps, email: string) {
  const address = email.trim().toLowerCase()
  if (address === '') return
  const { error } = await deps.supabase.from('leads').delete().eq('email', address)
  if (error) throw error
}

/** 2612-DEV-1062: the language remembered for this address. */
async function dropLanguage(deps: AdminDeps, email: string) {
  const address = email.trim().toLowerCase()
  if (address === '') return
  const { error } = await deps.supabase.from('email_languages').delete().eq('email', address)
  if (error) throw error
}

/** Zoom report rows kept under this address (2612-DEV-936) go entirely: they are only who joined. */
async function dropUnmatched(deps: AdminDeps, email: string) {
  const address = email.trim()
  if (address === '') return
  const { error } = await deps.supabase
    .from('zoom_unmatched_participants')
    .delete()
    .ilike('email', address.replace(/[\\%_]/g, (c) => `\\${c}`))
  if (error) throw error
}

/**
 * The email log names the person too (address, payload, and since ADR-022 the
 * delivery stamps). Keep the row for the audit count, drop who it was for.
 * Matched case-insensitively, as the RPC matches passes.
 */
async function scrubDeliveryLog(deps: AdminDeps, email: string) {
  const address = email.trim()
  if (address === '') return
  const { error } = await deps.supabase
    .from('notification_delivery_log')
    .update({ recipient: 'anonymised', payload: {}, admission_id: null })
    .ilike('recipient', address.replace(/[\\%_]/g, (c) => `\\${c}`))
  if (error) throw error
}
