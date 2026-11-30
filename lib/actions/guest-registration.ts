'use server'

import { z } from 'zod'
import { randomBytes } from 'crypto'
import * as React from 'react'
import { createServiceClient } from '@/lib/supabase/service'
import { sendTransactionalEmail } from '@/lib/email/send'
import { renderEmailTemplate } from '@/lib/email/templates/render'
import { GuestEventMagicLinkEmail } from '@/lib/email/templates/GuestEventMagicLinkEmail'
import { notifySharerOfRegistration, notifySharerOfCancellation, notifySharerOfAttendance } from '@/lib/notifications/share-events'
import { auth } from '@clerk/nextjs/server'
import { getBaseUrl } from '@/lib/utils/base-url'
import { consumeEmailCap, consumeRegistrationSlot } from '@/lib/rate-limit'
import { countAttendeesForCapacity, isCapacityViolation } from '@/lib/server/event-capacity'

// -- Types --------------------------------------------------------------------

export type RegisterGuestState = { success: boolean; error?: string }

type Lang = 'en' | 'bg'

function getMagicLinkSubject(lang: Lang, eventTitle: string): string {
  return lang === 'bg'
    ? `Вашата връзка за присъединяване: ${eventTitle}`
    : `Your link to join: ${eventTitle}`
}

function getEventFullMessage(lang: Lang): string {
  return lang === 'bg'
    ? 'Това събитие достигна максималния брой гости.'
    : 'This event has reached its guest capacity.'
}

// -- Schema -------------------------------------------------------------------

const schema = z.object({
  name:       z.string().min(2).max(100).trim(),
  email:      z.string().email().max(254),
  eventId:    z.string().uuid(),
  shareToken: z.string().optional(),
  lang:       z.enum(['en', 'bg']).default('en'),
})

// -- Abuse protection -----------------------------------------------------------

const REGISTRATION_THROTTLE_LIMIT = 30
const REGISTRATION_THROTTLE_WINDOW_MS = 60 * 60 * 1000
const GUEST_EMAIL_DAILY_CAP = 10
const GUEST_EMAIL_DAILY_WINDOW_MS = 24 * 60 * 60 * 1000

function getThrottledMessage(lang: Lang): string {
  return lang === 'bg'
    ? 'Твърде много опити. Моля, опитайте отново по-късно.'
    : 'Too many attempts. Please try again later.'
}

// -- Action -------------------------------------------------------------------

export async function registerGuest(
  _prev: RegisterGuestState,
  formData: FormData,
): Promise<RegisterGuestState> {
  // Honeypot: hidden field a human never fills. Non-empty -> bot. Generic
  // success, no DB write, no send — matches the real success screen so a bot
  // learns nothing from the response.
  const website = formData.get('website')
  if (typeof website === 'string' && website.trim() !== '') {
    return { success: true }
  }

  const parsed = schema.safeParse({
    name:       formData.get('name'),
    email:      formData.get('email'),
    eventId:    formData.get('eventId'),
    shareToken: formData.get('shareToken') ?? undefined,
    lang:       formData.get('lang') ?? undefined,
  })

  if (!parsed.success) {
    return { success: false, error: 'Please enter a valid name and email address.' }
  }

  const { name, email, eventId, shareToken, lang } = parsed.data
  const supabase = createServiceClient()

  // Verify event exists and has guest registration enabled
  const { data: event, error: eventError } = await supabase
    .from('calendar_events')
    .select('id, title, allow_guest_registration, end_time, guest_capacity, cancelled_at')
    .eq('id', eventId)
    .single()

  if (eventError || !event)            return { success: false, error: 'Event not found.' }
  // 2611-DEV-824: a cancelled event takes no new registrations (#821).
  if (event.cancelled_at)     return { success: false, error: 'This event has been cancelled.' }
  if (!event.allow_guest_registration) return { success: false, error: 'Registration is not available for this event.' }
  if (new Date(event.end_time).getTime() < Date.now())
    return { success: false, error: 'This event has already ended.' }

  // Resolve the absolute base URL BEFORE the first side effect (2608-DEV-713).
  // getBaseUrl() throws on a misconfigured environment, and everything below
  // this point is irreversible: the throttle slot, the upsert, the click count,
  // the daily email cap. Resolved down at the magic-link line instead, a broken
  // environment registered the guest, spent their cap, and then 500'd on the
  // link they never received — a half-success invisible to guest and admin
  // alike. Failing here returns the same "could not send" error with nothing
  // committed, so a retry after the fix is clean.
  let baseUrl: string
  try {
    baseUrl = await getBaseUrl()
  } catch (err) {
    console.error('registerGuest: could not resolve the app base URL', err)
    return { success: false, error: 'Could not send access link. Please try again.' }
  }

  // Resolve share token → share_link_id (null-safe). A revoked link must not
  // attribute a new registration — treat it the same as no token.
  let shareLinkId: string | null = null
  if (shareToken) {
    const { data: shareLink } = await supabase
      .from('event_share_links')
      .select('id')
      .eq('token', shareToken)
      .eq('event_id', eventId)
      .is('revoked_at', null)
      .single()
    shareLinkId = shareLink?.id ?? null
  }

  // Per-link (or per-event for token-less loads) registration throttle —
  // guards against a script hammering one share link / event with submissions.
  // Consuming, not merely reading: this submission has now spent a slot whether
  // or not the rest of the action succeeds (2608-DEV-625).
  const withinThrottle = await consumeRegistrationSlot({
    shareLinkId,
    eventId,
    windowMs: REGISTRATION_THROTTLE_WINDOW_MS,
    max: REGISTRATION_THROTTLE_LIMIT,
  })
  if (!withinThrottle) return { success: false, error: getThrottledMessage(lang) }

  // Reuse an existing, still-valid magic link for this (event, email) so a guest
  // who re-registers gets the SAME link resent rather than a fresh token that
  // silently invalidates the one already sitting in their inbox. Only the
  // attribution (share_link_id) and display name are refreshed. If there is no
  // prior registration, or the previous link has expired, mint a new token.
  const { data: existing } = await supabase
    .from('guest_registrations')
    .select('token, expires_at, share_link_id, cancelled_at')
    .eq('event_id', eventId)
    .eq('email', email)
    .maybeSingle()

  const now = Date.now()

  // A cancelled registration re-registering is a reactivation, not a resend —
  // never reuse the old token (DoD: re-register clears cancelled_at + refreshes
  // token), so force the upsert branch below.
  const reactivating = existing != null && existing.cancelled_at != null
  // Member rows (2608-DEV-705) carry token/expires_at NULL. They can never
  // surface here — `existing` is looked up by `.eq('email', …)` and a member row
  // has email NULL — but the explicit null checks are what let the compiler see
  // it, and they carry the reuse decision: a row with no token or no expiry is
  // not a link worth resending. Load-bearing, not defensive padding.
  const existingToken = existing?.token ?? null
  const reusable =
    existing != null
    && !reactivating
    && existingToken !== null
    && existing.expires_at !== null
    && new Date(existing.expires_at).getTime() > now

  // Capacity applies only when this submission adds a new active registrant
  // (brand-new guest, or a cancelled guest reactivating) — an already-active
  // guest resubmitting the form is not growing the headcount.
  const addsActiveGuest = existing == null || reactivating
  if (addsActiveGuest && event.guest_capacity != null) {
    // Approved role holders are excluded (2608-DEV-710 D10) — see
    // lib/server/event-capacity.ts.
    const attendees = await countAttendeesForCapacity(supabase, eventId)
    if (attendees >= event.guest_capacity) {
      return { success: false, error: getEventFullMessage(lang) }
    }
  }

  let token: string
  let registrationId: string
  if (reusable) {
    token = existingToken
    // Preserve first-touch attribution: only overwrite share_link_id when this
    // registration arrived through a share link. A direct re-registration
    // (no token) must not null out a prior sharer's attribution.
    const { data: updated, error: updateError } = await supabase
      .from('guest_registrations')
      .update({ name, lang, share_link_id: shareLinkId ?? existing.share_link_id })
      .eq('event_id', eventId)
      .eq('email', email)
      .select('id')
      .single()
    if (updateError) return { success: false, error: 'Registration failed. Please try again.' }
    registrationId = updated.id
  } else {
    token = randomBytes(32).toString('hex')
    const expiresAt = new Date(new Date(event.end_time).getTime() + 3 * 60 * 60 * 1000).toISOString()
    // Upsert covers the first registration (insert), re-registration after
    // expiry, and reactivation after cancel (all update the existing row with
    // a fresh token/expiry and clear cancelled_at). Keep first-touch
    // attribution when this re-registration carries no share link.
    const { data: upserted, error: upsertError } = await supabase
      .from('guest_registrations')
      .upsert(
        { event_id: eventId, email, name, lang, token, expires_at: expiresAt, cancelled_at: null, share_link_id: shareLinkId ?? existing?.share_link_id ?? null },
        { onConflict: 'event_id,email', ignoreDuplicates: false },
      )
      .select('id')
      .single()
    // The capacity check above is the fast path; trg_enforce_event_guest_capacity
    // (2608-DEV-718) is what actually holds the line when two submissions race
    // near the limit. Losing that race is "the event is full", not a transient
    // failure — telling this guest to try again would be telling them to retry
    // something that can never succeed.
    if (upsertError) {
      return isCapacityViolation(upsertError)
        ? { success: false, error: getEventFullMessage(lang) }
        : { success: false, error: 'Registration failed. Please try again.' }
    }
    registrationId = upserted.id
  }

  // Atomically increment click_count on the share link
  if (shareLinkId) {
    await supabase.rpc('increment_share_link_click', { link_id: shareLinkId })
  }

  // Overall guest-email cap (all templates) — over cap: skip only the send
  // (neutral, same shape as a real send so probing reveals nothing). The
  // registration itself already succeeded above, so the sharer still gets
  // notified below regardless of this guest's own cap.
  // The slot is spent here, not at send time — if sendTransactionalEmail below
  // fails, this attempt still counted (2608-DEV-625).
  const withinDailyCap = await consumeEmailCap({
    recipient: email,
    windowMs:  GUEST_EMAIL_DAILY_WINDOW_MS,
    max:       GUEST_EMAIL_DAILY_CAP,
  })

  if (withinDailyCap) {
    // Build magic link from the resolved app base URL
    const magicLink = `${baseUrl}/events/${eventId}/join?token=${token}`

    const html = await renderEmailTemplate(
      React.createElement(GuestEventMagicLinkEmail, {
        name,
        eventTitle:   event.title,
        magicLinkUrl: magicLink,
        lang,
      }),
    )

    const subject = getMagicLinkSubject(lang, event.title)

    const result = await sendTransactionalEmail({
      to:       email,
      subject,
      html,
      template: 'guest_event_magic_link',
      meta:     { eventId, name },
      registrationId,
    })

    if (!result.sent) {
      // Registration (upsert/update + click increment) already committed above —
      // the sharer's notification must not be contingent on this guest's own
      // send outcome.
      if (shareLinkId) notifySharerOfRegistration(shareLinkId, name)
      return { success: false, error: 'Could not send access link. Please try again.' }
    }
  }

  // Notify sharer — fire-and-forget, must not block the response
  if (shareLinkId) {
    notifySharerOfRegistration(shareLinkId, name)
  }

  return { success: true }
}

// -- Resend link --------------------------------------------------------------
// Neutral by design: the response is IDENTICAL whether or not `email` has a
// registration for `eventId`, so this cannot be used to enumerate registered
// guests. Rate caps via lib/rate-limit.ts: max 3 magic-link sends/hour/recipient,
// plus the shared 10/day overall guest-email cap.

export type ResendGuestLinkState = { success: true }

const RESEND_RATE_LIMIT = 3
const RESEND_RATE_WINDOW_MS = 60 * 60 * 1000
const MAGIC_LINK_TEMPLATE = 'guest_event_magic_link'

const NEUTRAL_RESULT: ResendGuestLinkState = { success: true }

export async function resendGuestLink(eventId: string, email: string): Promise<ResendGuestLinkState> {
  const parsed = z.object({ eventId: z.string().uuid(), email: z.string().email() }).safeParse({ eventId, email })
  if (!parsed.success) return NEUTRAL_RESULT

  const supabase = createServiceClient()

  const { data: event } = await supabase
    .from('calendar_events')
    .select('id, title, allow_guest_registration, end_time, cancelled_at')
    .eq('id', eventId)
    .single()

  if (!event || !event.allow_guest_registration) return NEUTRAL_RESULT
  if (event.cancelled_at) return NEUTRAL_RESULT
  if (new Date(event.end_time).getTime() < Date.now()) return NEUTRAL_RESULT

  // Same rule as registerGuest (2608-DEV-713): resolve before the first side
  // effect — the two cap consumptions and the expires_at refresh below. The
  // neutral result is the correct failure here; this path must stay
  // non-enumerable, and returning early on a broken environment makes it MORE
  // uniform, not less (no cap is spent, no expiry moves, no 500 leaks).
  let baseUrl: string
  try {
    baseUrl = await getBaseUrl()
  } catch (err) {
    console.error('resendGuestLink: could not resolve the app base URL', err)
    return NEUTRAL_RESULT
  }

  const { data: reg } = await supabase
    .from('guest_registrations')
    .select('id, name, token, lang')
    .eq('event_id', eventId)
    .eq('email', email)
    .maybeSingle()

  if (!reg) return NEUTRAL_RESULT

  // Rate cap — count sends to this recipient in the trailing hour, regardless
  // of which event they were for (per-recipient, not per-event).
  const withinResendCap = await consumeEmailCap({
    recipient: email,
    template:  MAGIC_LINK_TEMPLATE,
    windowMs:  RESEND_RATE_WINDOW_MS,
    max:       RESEND_RATE_LIMIT,
  })
  if (!withinResendCap) return NEUTRAL_RESULT

  // Overall guest-email cap (all templates), shared with registerGuest. Order
  // is deliberate and asserted by the tests: a recipient already over the daily
  // cap has burned an hourly slot above. Harmless — they are blocked either way.
  const withinDailyCap = await consumeEmailCap({
    recipient: email,
    windowMs:  GUEST_EMAIL_DAILY_WINDOW_MS,
    max:       GUEST_EMAIL_DAILY_CAP,
  })
  if (!withinDailyCap) return NEUTRAL_RESULT

  // Refresh expiry per the T2 rule (event.end_time + 3h); keep the existing
  // token so any copy of the link already sent still resolves.
  const expiresAt = new Date(new Date(event.end_time).getTime() + 3 * 60 * 60 * 1000).toISOString()
  await supabase
    .from('guest_registrations')
    .update({ expires_at: expiresAt })
    .eq('id', reg.id)

  const lang: Lang = reg.lang === 'bg' ? 'bg' : 'en'
  // `reg` was looked up by `.eq('email', …)` above, which never matches a member
  // row (2608-DEV-705 member rows have email NULL), so this is a guest row by
  // construction and `reg.token` is non-null despite the column now being
  // nullable. Note this interpolation would NOT fail the build if that ever
  // stopped holding — a null token stringifies to "null" in the URL rather than
  // raising — so the invariant is the only thing protecting the link.
  const magicLink = `${baseUrl}/events/${eventId}/join?token=${reg.token}`

  const html = await renderEmailTemplate(
    React.createElement(GuestEventMagicLinkEmail, {
      name:         reg.name,
      eventTitle:   event.title,
      magicLinkUrl: magicLink,
      lang,
    }),
  )

  const subject = getMagicLinkSubject(lang, event.title)

  await sendTransactionalEmail({
    to:       email,
    subject,
    html,
    template: MAGIC_LINK_TEMPLATE,
    meta:     { eventId, name: reg.name, resend: true },
    registrationId: reg.id,
  })

  return NEUTRAL_RESULT
}

// -- Cancel (guest self-service "can't attend") --------------------------------
// Soft-cancel only — the row is kept for stats. Idempotent: cancelling an
// already-cancelled registration is a no-op success, not an error, since a
// double-click or back-button resubmit must not surface a failure.

export type CancelGuestRegistrationState = { success: boolean; error?: string }

const cancelSchema = z.object({ token: z.string().min(1) })

export async function cancelGuestRegistration(
  _prev: CancelGuestRegistrationState,
  formData: FormData,
): Promise<CancelGuestRegistrationState> {
  const parsed = cancelSchema.safeParse({ token: formData.get('token') })
  if (!parsed.success) return { success: false, error: 'Invalid link.' }

  const supabase = createServiceClient()

  const { data: reg } = await supabase
    .from('guest_registrations')
    .select('id, name, share_link_id, cancelled_at')
    .eq('token', parsed.data.token)
    .maybeSingle()

  if (!reg) return { success: false, error: 'Invalid link.' }
  if (reg.cancelled_at != null) return { success: true }

  const { error } = await supabase
    .from('guest_registrations')
    .update({ cancelled_at: new Date().toISOString() })
    .eq('id', reg.id)
    .is('cancelled_at', null)

  if (error) return { success: false, error: 'Could not cancel. Please try again.' }

  if (reg.share_link_id) {
    notifySharerOfCancellation(reg.share_link_id, reg.name)
  }

  return { success: true }
}

// -- Join click (2611-DEV-885, ADR-022 stage 4) --------------------------------

const joinClickSchema = z.object({
  eventId: z.string().uuid(),
  // A guest carries the magic-link token; a member is identified by Clerk.
  token:   z.string().min(1).max(200).optional(),
})

/**
 * Records the first press of the Join button. Loading the join page writes
 * nothing to attendance, because mail scanners and link previews load it too.
 * Stamps `join_clicked_at` and, for screens that still read it, the legacy
 * `attended_at`, once. Never throws: the button opens the meeting regardless.
 */
export async function recordJoinClick(input: { eventId: string; token?: string }): Promise<{ ok: boolean }> {
  const parsed = joinClickSchema.safeParse(input)
  if (!parsed.success) return { ok: false }
  const { eventId, token } = parsed.data

  try {
    const supabase = createServiceClient()
    let query = supabase
      .from('guest_registrations')
      .select('id, name, share_link_id, expires_at, calendar_events(cancelled_at)')
      .eq('event_id', eventId)
      .is('cancelled_at', null)

    if (token !== undefined) {
      query = query.eq('token', token)
    } else {
      const { userId } = await auth()
      if (!userId) return { ok: false }
      const { data: profile, error } = await supabase.from('profiles').select('id').eq('clerk_id', userId).maybeSingle()
      if (error) throw error
      if (!profile) return { ok: false }
      query = query.eq('profile_id', profile.id)
    }

    const { data: reg, error } = await query.maybeSingle()
    if (error) throw error
    if (!reg) return { ok: false }
    if (reg.expires_at !== null && new Date(reg.expires_at) < new Date()) return { ok: false }
    if ((reg.calendar_events as unknown as { cancelled_at: string | null } | null)?.cancelled_at) return { ok: false }

    const now = new Date().toISOString()
    const { data: stamped, error: stampError } = await supabase
      .from('guest_registrations')
      .update({ join_clicked_at: now, attended_at: now, status: 'confirmed' })
      .eq('id', reg.id)
      .is('join_clicked_at', null)
      .select('id')
    if (stampError) throw stampError

    // Only the first press notifies, so a second click or a retry never mails twice.
    if (reg.share_link_id && stamped.length > 0) notifySharerOfAttendance(reg.share_link_id, reg.name)
    return { ok: true }
  } catch (err) {
    console.error('[guest-registration] recordJoinClick', err instanceof Error ? err.name : 'error')
    return { ok: false }
  }
}
