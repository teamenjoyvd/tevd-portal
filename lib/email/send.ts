import { Resend } from 'resend'
import { createServiceClient } from '@/lib/supabase/service'
import { emailAllowed, loadPreferencesRow } from '@/lib/notifications/preferences'

// -- Lazy-init Resend client --------------------------------------------------
// Not constructed at module load so missing key in dev doesn't crash boot.
let _resend: Resend | null = null
function getResend(): Resend {
  if (!_resend) _resend = new Resend(process.env.RESEND_API_KEY)
  return _resend
}

// -- Settings cache -----------------------------------------------------------
// The email_config row is fetched once per cold start; re-fetched if stale.
let _configCache: EmailConfig | null = null
let _configFetchedAt = 0
const CONFIG_TTL_MS = 60_000 // 1 minute

export type EmailConfig = {
  enabled: boolean
  notification_types: Record<string, boolean>
  alert_recipient: string
}

export async function getEmailConfig(): Promise<EmailConfig> {
  const now = Date.now()
  if (_configCache && now - _configFetchedAt < CONFIG_TTL_MS) return _configCache

  const supabase = createServiceClient()
  const { data } = await supabase
    .from('notification_config')
    .select('value')
    .eq('key', 'email_settings')
    .single()

  _configCache = (data?.value as EmailConfig) ?? { enabled: false, notification_types: {}, alert_recipient: '' }
  _configFetchedAt = now
  return _configCache
}

// -- Shared payload type ------------------------------------------------------

export type SendEmailPayload = {
  /** Resend "from" address. Defaults to the team noreply. */
  from?: string
  to: string
  subject: string
  /** Pre-rendered HTML string -- use renderEmailTemplate() from templates/render.ts */
  html: string
  /** Template key used for log + admin toggle check e.g. 'trip_registration_status' */
  template: string
  /** Any serialisable metadata to store in notification_delivery_log.payload (profile IDs, amounts...) */
  meta?: Record<string, unknown>
  /**
   * The recipient's profile, when the recipient is a member. sendNotificationEmail
   * then also honours that member's own notification preferences (2611-DEV-881).
   * Leave unset for mail to a non-member (a guest, the admin alert address).
   * Ignored by sendTransactionalEmail.
   */
  recipientProfileId?: string
  /** The ticket admission this email is for. Lets Resend's delivery events reach the person (ADR-022). */
  admissionId?: string
  /** The queue row this email was claimed from: Retry in the email log puts that row back. */
  queueId?: string
  /** Base64 content. With a contentId the HTML can show it as `cid:<contentId>`. */
  attachments?: { filename: string; content: string; contentId?: string }[]
}

export type TransactionalEmailResult =
  /** `usedToday`: emails sent today. Resend says so only on its free plan, which allows 100 a day. */
  | { sent: true; usedToday?: number }
  | { sent: false; error: string }

// -- Resending a failed email ---------------------------------------------------

/**
 * Templates an admin may resend from the email log. A failed one keeps its
 * subject and HTML under `payload.resend` (2612-DEV-1058): `meta` holds only
 * ids, so nothing could be rebuilt from it. Never add mail that carries a code,
 * a ticket or a personal link; those have their own resend.
 */
const RESENDABLE: ReadonlySet<string> = new Set([
  'payment_status', 'abo_verification_result', 'welcome_email', 'trip_registration_status',
  'event_role_request_result', 'spouse_link_request',
  'share_guest_registered', 'share_guest_attended', 'share_guest_cancelled', 'share_guest_interested',
])

export type ResendCopy = { subject: string; html: string }

/** The copy kept with a failed log row, if there is one. */
export function resendCopy(payload: unknown): ResendCopy | null {
  const kept = (payload as { resend?: Partial<ResendCopy> } | null)?.resend
  return typeof kept?.subject === 'string' && typeof kept.html === 'string' ? { subject: kept.subject, html: kept.html } : null
}

// -- Core dispatcher (private) ------------------------------------------------
// Owns: Resend call, error capture, audit log write.
// Never throws. Does not read email_config -- gates are the caller's concern.

async function _dispatch(
  payload: SendEmailPayload,
): Promise<TransactionalEmailResult> {
  const supabase = createServiceClient()
  const from = payload.from ?? 'TeamEnjoyVD <noreply@teamenjoyvd.com>'

  let status: 'sent' | 'failed'
  let resendId: string | null = null
  let usedToday: number | undefined
  let errorMsg: string | null = null

  try {
    const { data, error, headers } = await getResend().emails.send({
      from,
      to:      payload.to,
      subject: payload.subject,
      html:    payload.html,
      attachments: payload.attachments,
    })

    if (error) throw new Error(error.message)
    resendId = data?.id ?? null
    const used = Number(headers?.['x-resend-daily-quota'] ?? NaN)
    if (Number.isFinite(used)) usedToday = used
    status   = 'sent'
  } catch (err) {
    status   = 'failed'
    errorMsg = err instanceof Error ? err.message : String(err)
  }

  const keep = status === 'failed' && RESENDABLE.has(payload.template)
  const logged = keep ? { ...payload.meta, resend: { subject: payload.subject, html: payload.html } } : (payload.meta ?? {})

  // -- Audit log -- never throws ----------------------------------------------
  try {
    await supabase.from('notification_delivery_log').insert({
      channel:   'email',
      template:  payload.template,
      recipient: payload.to,
      payload:   logged as import('@/types/supabase').Json,
      status,
      resend_id: resendId,
      error:     errorMsg,
      admission_id:    payload.admissionId ?? null,
      queue_id:        payload.queueId ?? null,
      created_at: new Date().toISOString(),
    })
  } catch {
    // Logging failure must never propagate.
  }

  if (status === 'sent') return usedToday === undefined ? { sent: true } : { sent: true, usedToday }
  return { sent: false, error: errorMsg ?? 'Unknown error' }
}

// -- Notification dispatcher --------------------------------------------------

/**
 * Resilient notification email dispatcher.
 *
 * - Never throws -- all errors are caught and written to notification_delivery_log.
 * - Respects the system-wide `email_config.enabled` flag.
 * - Respects per-notification-type toggles in `email_config.notification_types`.
 * - With `recipientProfileId`, respects that member's notification preferences
 *   (global email switch and per-template keys).
 * - Every attempt (success or failure) is written to notification_delivery_log for auditability.
 *
 * Known callers (dynamic imports evade grep — verify manually after any rename):
 * - `app/api/admin/members/verify/[id]/route.ts`
 * - `app/api/admin/event-role-requests/[id]/route.ts`
 * - `app/api/profile/payments/route.ts`
 * - `lib/notifications/share-events.ts` (static import, via `sendShareNotification`)
 */
export async function sendNotificationEmail(payload: SendEmailPayload): Promise<void> {
  const config = await getEmailConfig()

  // -- System-level gate ------------------------------------------------------
  // `!== true`, not `!`: `enabled` arrives from JSONB through the cast above, so
  // a malformed row could hold "false" (truthy) or 1. A master kill switch fails
  // closed (2612-DEV-1004, as share-events does since 2608-DEV-715).
  if (config.enabled !== true) return

  // -- Per-type gate ----------------------------------------------------------
  if (config.notification_types[payload.template] === false) return

  // -- Member gate ------------------------------------------------------------
  if (payload.recipientProfileId) {
    if (!(await isEmailAllowedFor(payload.recipientProfileId, payload.template))) return
  }

  await _dispatch(payload)
  // Result intentionally discarded -- fire-and-forget contract.
}

/**
 * Whether this member accepts notification emails with this template. Fails
 * open on a read error, like the in-app gate in SQL: an outage must not
 * silently drop mail the member never opted out of.
 */
export async function isEmailAllowedFor(profileId: string, template: string): Promise<boolean> {
  try {
    const row = await loadPreferencesRow(createServiceClient(), profileId)
    return emailAllowed(row, template)
  } catch (err) {
    console.error('[email] preference read failed, sending anyway:', err)
    return true
  }
}

// -- Transactional dispatcher -------------------------------------------------

/**
 * Transactional email dispatcher for flows where the email IS the feature
 * (e.g. magic links, access links).
 *
 * - Bypasses `email_config.enabled` -- a master kill switch must not block auth flows.
 * - Bypasses per-type toggles.
 * - Returns a typed result -- caller decides how to handle failure.
 * - Does NOT swallow errors.
 * - Still writes to notification_delivery_log for auditability.
 */
export async function sendTransactionalEmail(
  payload: SendEmailPayload,
): Promise<TransactionalEmailResult> {
  return _dispatch(payload)
}
