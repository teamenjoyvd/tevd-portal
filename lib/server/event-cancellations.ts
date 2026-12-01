import * as React from 'react'
import type { createServiceClient } from '@/lib/supabase/service'
import { sendTransactionalEmail, type SendEmailPayload, type TransactionalEmailResult } from '@/lib/email/send'
import { renderEmailTemplate } from '@/lib/email/templates/render'
import { GuestEventCancelledEmail } from '@/lib/email/templates/GuestEventCancelledEmail'
import {
  CANCEL_NOTICE_SUBJECT,
  EventCancelledNoticeEmail,
  type CancelNoticeVariant,
} from '@/lib/email/templates/EventCancelledNoticeEmail'
import { formatDateTime } from '@/lib/format'
import { isTicketedEvent } from '@/lib/server/meeting-url-visibility'
import { cancelSession } from '@/lib/server/tickets/admin'
import type { ZoomPort } from '@/lib/server/tickets/zoom-port'

type ServiceClient = ReturnType<typeof createServiceClient>
type Lang = 'en' | 'bg'

export type CancellationDeps = {
  supabase: ServiceClient
  zoom: ZoomPort
  send?: (payload: SendEmailPayload) => Promise<TransactionalEmailResult>
}

/** One run takes at most this many events; the cron comes back in 5 minutes. */
const BATCH = 5
/** While one run works on an event, another run leaves it alone this long. */
const LEASE_MS = 10 * 60_000
/** A notice that failed this often is left for the admin (#829). */
export const MAX_ATTEMPTS = 3

type DueEvent = {
  id: string
  title: string
  start_time: string
  end_time: string
  source: string
  series_key: string | null
  allow_guest_registration: boolean | null
  tickets_cancelled_at: string | null
}

/** One person to tell. `key` is who they are: one notice per key per event. */
type Notice = {
  key: string
  kind: 'guest' | 'member' | 'role' | 'ticket'
  /** Where the email goes; null sends none (no contact_email, or a ticket notice already covers it). */
  email: string | null
  /** The member to notify in-app, if any. */
  profileId: string | null
  name: string
  lang: Lang
  variant: CancelNoticeVariant | 'attendee'
}

export type CancellationResult = { finalised: number; pending: number; failed: string[] }

/**
 * The `event-cancellations` job (2611-DEV-826). For each cancelled event whose
 * grace period is over: the ticket consequences, one notice per person
 * attached, its queued reminders dropped, then cancel_finalised_at. Safe to
 * re-run: who was told is recorded in event_cancel_notices, and an event is
 * finalised only once everyone was.
 */
export async function finaliseCancellations(deps: CancellationDeps): Promise<CancellationResult> {
  const { supabase } = deps
  const now = new Date()
  const { data: due, error } = await supabase
    .from('calendar_events')
    .select('id')
    .not('cancelled_at', 'is', null)
    .is('cancel_finalised_at', null)
    .lte('cancel_finalise_at', now.toISOString())
    .order('cancel_finalise_at')
    .limit(BATCH)
  if (error) throw error

  const result: CancellationResult = { finalised: 0, pending: 0, failed: [] }
  for (const { id } of due ?? []) {
    try {
      const event = await lease(supabase, id, now)
      if (event === null) continue
      if (await finaliseOne(deps, event)) result.finalised++
      else result.pending++
    } catch (err) {
      // Left unfinalised; the lease runs out and a later run tries again.
      console.error('[event-cancellations]', id, err instanceof Error ? err.message : 'error')
      result.failed.push(id)
    }
  }
  return result
}

/**
 * Takes the event for this run by moving cancel_finalise_at past the lease.
 * Null when another run has it, or it was restored or finalised meanwhile.
 */
async function lease(supabase: ServiceClient, id: string, now: Date): Promise<DueEvent | null> {
  const { data, error } = await supabase
    .from('calendar_events')
    .update({ cancel_finalise_at: new Date(now.getTime() + LEASE_MS).toISOString() })
    .eq('id', id)
    .not('cancelled_at', 'is', null)
    .is('cancel_finalised_at', null)
    .lte('cancel_finalise_at', now.toISOString())
    .select('id, title, start_time, end_time, source, series_key, allow_guest_registration, tickets_cancelled_at')
    .maybeSingle()
  if (error) throw error
  return data
}

/** True when the event is finalised; false while a notice is still owed. */
async function finaliseOne(deps: CancellationDeps, event: DueEvent): Promise<boolean> {
  const { supabase } = deps
  if (event.tickets_cancelled_at === null && (await isTicketedEvent(supabase, event))) {
    await cancelSession({ supabase, zoom: deps.zoom, adminId: null }, event.id)
  }

  const notices = await recipients(supabase, event)
  const { data: done, error } = await supabase
    .from('event_cancel_notices')
    .select('recipient, attempts, sent_at')
    .eq('event_id', event.id)
  if (error) throw error
  const record = new Map((done ?? []).map((r) => [r.recipient, r]))

  let owed = false
  for (const notice of notices) {
    const prior = record.get(notice.key)
    if (prior?.sent_at) continue
    const attempts = prior?.attempts ?? 0
    if (attempts >= MAX_ATTEMPTS) {
      owed = true
      continue
    }
    const failure = await deliver(deps, event, notice)
    const { error: writeError } = await supabase.from('event_cancel_notices').upsert({
      event_id: event.id,
      recipient: notice.key,
      kind: notice.kind,
      attempts: attempts + 1,
      sent_at: failure === null ? new Date().toISOString() : null,
      last_error: failure,
    })
    if (writeError) throw writeError
    if (failure !== null) owed = true
  }
  if (owed) return false

  // Reminders for an event that will not happen.
  const { error: queueError } = await supabase
    .from('notification_queue')
    .delete()
    .eq('event_id', event.id)
    .in('status', ['pending', 'claimed', 'failed'])
  if (queueError) throw queueError

  const { error: doneError } = await supabase
    .from('calendar_events')
    .update({ cancel_finalised_at: new Date().toISOString() })
    .eq('id', event.id)
    .not('cancelled_at', 'is', null)
  if (doneError) throw doneError
  return true
}

/** The in-app row, then the email. Null on success, else what failed. */
async function deliver(deps: CancellationDeps, event: DueEvent, notice: Notice): Promise<string | null> {
  if (notice.profileId !== null) {
    const { error } = await deps.supabase.from('member_notifications').insert({
      profile_id: notice.profileId,
      type: 'event_cancelled' as const,
      title: notice.lang === 'bg' ? 'Събитието е отменено' : 'Event cancelled',
      message: `${event.title} · ${formatDateTime(event.start_time)}`,
      action_url: '/calendar',
    })
    if (error) return `in-app: ${error.message}`
  }
  if (notice.email === null) return null

  const attendee = notice.variant === 'attendee'
  const html = attendee
    ? await renderEmailTemplate(
        React.createElement(GuestEventCancelledEmail, { guestName: notice.name, eventTitle: event.title, lang: notice.lang }),
      )
    : await renderEmailTemplate(
        React.createElement(EventCancelledNoticeEmail, {
          name: notice.name,
          eventTitle: event.title,
          eventDateLabel: formatDateTime(event.start_time),
          variant: notice.variant as CancelNoticeVariant,
        }),
      )
  const subject = !attendee
    ? CANCEL_NOTICE_SUBJECT(event.title)
    : notice.lang === 'bg'
      ? `${event.title} беше отменено`
      : `${event.title} has been cancelled`
  const sent = await (deps.send ?? sendTransactionalEmail)({
    to: notice.email,
    subject,
    html,
    template: attendee ? 'guest_event_cancelled' : 'event_cancelled_notice',
    meta: { eventId: event.id, kind: notice.kind },
  })
  return sent.sent ? null : `email: ${sent.error}`
}

const emailKey = (email: string) => `email:${email.trim().toLowerCase()}`

/**
 * Everyone attached, one notice each. A person in more than one group gets the
 * notice that says the most: ticket, then role, then attendance.
 */
async function recipients(supabase: ServiceClient, event: DueEvent): Promise<Notice[]> {
  const byKey = new Map<string, Notice>()
  const add = (n: Notice) => {
    if (!byKey.has(n.key)) byKey.set(n.key, n)
  }
  // A member whose address already has a ticket notice still gets the in-app row, but no second email.
  const memberEmail = (email: string | null | undefined) =>
    email == null || email === '' || byKey.has(emailKey(email)) ? null : email

  const { tickets, places } = await ticketHolders(supabase, event)
  for (const n of tickets) add(n)

  const { data: roles, error: rolesError } = await supabase
    .from('event_role_requests')
    .select('profile_id, profiles!event_role_requests_profile_id_fkey(first_name, contact_email)')
    .eq('event_id', event.id)
    .is('cancelled_at', null)
    .in('status', ['pending', 'approved'])
  if (rolesError) throw rolesError
  for (const r of roles ?? []) {
    add({
      key: `profile:${r.profile_id}`,
      kind: 'role',
      email: memberEmail(r.profiles?.contact_email),
      profileId: r.profile_id,
      name: r.profiles?.first_name ?? '',
      lang: 'en',
      variant: 'role',
    })
  }

  // A free place is attendance, after tickets and roles.
  for (const n of places) add(n.kind === 'member' ? { ...n, email: memberEmail(n.email) } : n)

  const { data: regs, error: regsError } = await supabase
    .from('guest_registrations')
    .select('profile_id, email, name, lang, profiles!guest_registrations_profile_id_fkey(contact_email)')
    .eq('event_id', event.id)
    .is('cancelled_at', null)
  if (regsError) throw regsError
  for (const r of regs ?? []) {
    const lang: Lang = r.lang === 'bg' ? 'bg' : 'en'
    if (r.profile_id !== null) {
      add({
        key: `profile:${r.profile_id}`,
        kind: 'member',
        email: memberEmail(r.profiles?.contact_email),
        profileId: r.profile_id,
        name: r.name,
        lang,
        variant: 'attendee',
      })
    } else if (r.email !== null) {
      add({ key: emailKey(r.email), kind: 'guest', email: r.email, profileId: null, name: r.name, lang, variant: 'attendee' })
    }
  }
  return [...byKey.values()]
}

/**
 * Active passes that cover this event: a ticket for it alone, or a series pass
 * that `cancel_ticketed_session` extended (the same rule as that function).
 */
async function ticketHolders(supabase: ServiceClient, event: DueEvent): Promise<{ tickets: Notice[]; places: Notice[] }> {
  const products = supabase.from('ticket_products').select('id, kind, event_id, series_key, validity_days')
  const { data: covering, error } = await (event.series_key === null
    ? products.eq('event_id', event.id)
    : products.or(`event_id.eq.${event.id},series_key.eq.${event.series_key}`))
  if (error) throw error
  if (!covering || covering.length === 0) return { tickets: [], places: [] }

  const { data: passes, error: passError } = await supabase
    .from('ticket_passes')
    .select('id, holder_email, holder_name, holder_profile_id, product_id, expires_at')
    .in('product_id', covering.map((p) => p.id))
    .eq('status', 'active')
    .lt('created_at', event.end_time)
  if (passError) throw passError

  const productById = new Map(covering.map((p) => [p.id, p]))
  // 2611-DEV-907: a free registration is a place, not a ticket: it gets the
  // attendee notice. Only a place still held when the event was cancelled
  // counts; one the person (or an admin) ended has cancelled_at, while the
  // job's own revoke (cancelSession, which runs first) leaves it empty.
  const free = (passes ?? []).filter((p) => productById.get(p.product_id)?.kind === 'free_registration')
  const placed = new Set<string>()
  if (free.length > 0) {
    const { data: places, error: placeError } = await supabase
      .from('ticket_admissions')
      .select('pass_id')
      .eq('event_id', event.id)
      .in('pass_id', free.map((p) => p.id))
      .is('cancelled_at', null)
    if (placeError) throw placeError
    for (const a of places ?? []) placed.add(a.pass_id)
  }

  const out = new Map<string, Notice>()
  const places: Notice[] = []
  for (const pass of passes ?? []) {
    const product = productById.get(pass.product_id)
    if (!product) continue
    if (product.kind === 'free_registration') {
      if (!placed.has(pass.id)) continue
      places.push(pass.holder_profile_id !== null
        ? { key: `profile:${pass.holder_profile_id}`, kind: 'member', email: pass.holder_email || null, profileId: pass.holder_profile_id, name: pass.holder_name, lang: 'bg', variant: 'attendee' }
        : { key: emailKey(pass.holder_email), kind: 'guest', email: pass.holder_email, profileId: null, name: pass.holder_name, lang: 'bg', variant: 'attendee' })
      continue
    }
    const series = product.series_key !== null && product.series_key === event.series_key && product.validity_days !== null
    if (series && Date.parse(pass.expires_at) <= Date.parse(event.start_time)) continue
    const key = emailKey(pass.holder_email)
    // Someone holding both kinds hears that the team will contact them.
    if (out.get(key)?.variant === 'ticket_contact') continue
    out.set(key, {
      key,
      kind: 'ticket',
      email: pass.holder_email,
      profileId: null,
      name: pass.holder_name,
      lang: 'bg',
      variant: series ? 'ticket_extended' : 'ticket_contact',
    })
  }
  return { tickets: [...out.values()], places }
}

export type CancelAudience = {
  /** What `cancel_event` would do now: delete an event nobody is attached to, else cancel it. */
  outcome: 'delete' | 'cancel'
  guests: number
  roleHolders: number
  ticketHolders: number
}

/**
 * What the admin confirm dialog states before cancelling (2611-DEV-827). The
 * outcome is `event_attachments`, the rule cancel_event itself uses; the counts
 * are the people the finalisation job will tell, one per person. Null when the
 * event does not exist.
 */
export async function cancelAudience(supabase: ServiceClient, eventId: string): Promise<CancelAudience | null> {
  const { data: event, error } = await supabase
    .from('calendar_events')
    .select('id, title, start_time, end_time, source, series_key, allow_guest_registration, tickets_cancelled_at')
    .eq('id', eventId)
    .maybeSingle()
  if (error) throw error
  if (event === null) return null

  const { data: attached, error: attachedError } = await supabase.rpc('event_attachments', { p_event_id: eventId })
  if (attachedError) throw attachedError
  const row = attached?.[0]
  const any = row !== undefined && row.guests + row.role_holders + row.ticket_rows > 0
  if (!any) return { outcome: 'delete', guests: 0, roleHolders: 0, ticketHolders: 0 }

  const notices = await recipients(supabase, event)
  const count = (...kinds: Notice['kind'][]) => notices.filter((n) => kinds.includes(n.kind)).length
  return { outcome: 'cancel', guests: count('guest', 'member'), roleHolders: count('role'), ticketHolders: count('ticket') }
}
