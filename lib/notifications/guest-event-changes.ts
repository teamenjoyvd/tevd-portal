// ── lib/notifications/guest-event-changes.ts ─────────────────────────────
// Non-blocking notification helpers for the event-change/cancel guest
// lifecycle. Always call without await — a failing email must never block
// the admin request. Mirrors lib/notifications/share-events.ts.

import { createServiceClient } from '@/lib/supabase/service'
import { renderEmailMessage } from '@/lib/email/messages/EmailMessageView'
import { endChanged, joinLinkChanged, timeChanged } from '@/lib/email/messages/events'
import type { EmailMessage, Lang } from '@/lib/email/messages/types'
import { sendTransactionalEmail } from '@/lib/email/send'
import { joinPagePath } from '@/lib/join-link'
import { consumeEmailCap } from '@/lib/rate-limit'
import { EMAIL_EVENT_COLUMNS, eventCard, toEmailEvent, type EmailEvent } from '@/lib/server/email-event'
import { DEFAULT_EMAIL_LANG, emailLanguages } from '@/lib/server/email-language'
import type { AttendMode } from '@/lib/server/tickets/flow'
import { getBaseUrl } from '@/lib/utils/base-url'

// At most this many notification emails to one address a day: keeps
// admin-triggered email volume under a per-recipient abuse guard.
const GUEST_EMAIL_DAILY_CAP = 10
const GUEST_EMAIL_DAILY_WINDOW_MS = 24 * 60 * 60 * 1000

export type DiffableEvent = {
  start_time:  string
  end_time:    string
  meeting_url: string | null
}

/** What changed for someone who has a place. Never the meeting link itself: the portal's join page opens it. */
export type EventChange = { wasStart: string | null; newEnd: string | null; newLink: boolean }

/**
 * The changes worth an email on an admin edit; null when there are none. Kept
 * in step with hasTrackedChange in AdminCalendarClient, which warns the admin.
 * A link that was only removed gives people nothing to use, so it is not one.
 */
export function diffEventFields(prev: DiffableEvent, next: DiffableEvent): EventChange | null {
  const moved = (a: string, b: string) => Date.parse(a) !== Date.parse(b)
  const link = next.meeting_url ?? ''
  const change: EventChange = {
    wasStart: moved(prev.start_time, next.start_time) ? prev.start_time : null,
    newEnd: moved(prev.end_time, next.end_time) ? next.end_time : null,
    newLink: link !== '' && link !== (prev.meeting_url ?? ''),
  }
  return change.wasStart === null && change.newEnd === null && !change.newLink ? null : change
}

export type Recipient = { email: string; admissionId: string; mode: AttendMode }
type ServiceClient = ReturnType<typeof createServiceClient>

/**
 * Who an event-change email goes to, per event: guests holding a live ticket
 * admission, one entry per address.
 * 2612-DEV-928: the admin calendar's "N will be notified" counts these same
 * lists, so the dialog and the email always agree.
 */
export async function listEventRecipients(supabase: ServiceClient, eventIds: string[]): Promise<Map<string, Recipient[]>> {
  const byEvent = new Map<string, Recipient[]>()
  if (eventIds.length === 0) return byEvent

  // Every registration is a ticket admission (2612-DEV-934: guest_registrations
  // is frozen). Guests only: a member (holder profile) is not mailed here.
  const { data: places, error: placesError } = await supabase
    .from('ticket_admissions')
    .select('id, event_id, mode, attendee_email, ticket_passes!inner(holder_email, holder_profile_id)')
    .in('event_id', eventIds)
    .is('cancelled_at', null)
    .neq('status', 'revoked')
  if (placesError) throw placesError

  const seen = new Set<string>()
  const push = (eventId: string, email: string | null, admissionId: string, mode: AttendMode) => {
    if (!email) return
    const key = `${eventId} ${email.trim().toLowerCase()}`
    if (seen.has(key)) return
    seen.add(key)
    const list = byEvent.get(eventId) ?? []
    list.push({ email, admissionId, mode })
    byEvent.set(eventId, list)
  }
  // Members' addresses live on profiles; delivering to them is 2608-DEV-707's job.
  for (const a of places ?? []) {
    if (a.ticket_passes.holder_profile_id !== null) continue
    push(a.event_id, a.attendee_email ?? a.ticket_passes.holder_email, a.id, a.mode as AttendMode)
  }
  return byEvent
}

/** One email per person, the change that matters most first. Null: nothing here concerns them. */
export function changeMessage(
  lang: Lang, event: EmailEvent, change: EventChange, to: Pick<Recipient, 'admissionId' | 'mode'>, baseUrl: string,
): EmailMessage | null {
  const card = eventCard(lang, event, [to.mode])
  const url = to.mode === 'online' ? `${baseUrl}${joinPagePath(event.id, to.admissionId)}` : null
  if (change.wasStart !== null) return timeChanged(lang, { event: { ...card, wasStart: change.wasStart }, url, newLink: change.newLink })
  if (change.newLink && url !== null) return joinLinkChanged(lang, { event: card, url })
  return change.newEnd === null ? null : endChanged(lang, { event: card, end: change.newEnd })
}

async function notify(eventId: string, change: EventChange): Promise<void> {
  const supabase = createServiceClient()
  const { data, error } = await supabase.from('calendar_events').select(EMAIL_EVENT_COLUMNS).eq('id', eventId).maybeSingle()
  if (error) throw error
  if (data === null) return
  const event = toEmailEvent(data)
  const recipients = (await listEventRecipients(supabase, [eventId])).get(eventId) ?? []
  const languages = await emailLanguages(supabase, recipients.map((r) => r.email))
  const baseUrl = await getBaseUrl()

  for (const to of recipients) {
    const lang = languages.get(to.email.trim().toLowerCase()) ?? DEFAULT_EMAIL_LANG
    const message = changeMessage(lang, event, change, to, baseUrl)
    if (message === null) continue
    const withinDailyCap = await consumeEmailCap({
      recipient: to.email,
      windowMs:  GUEST_EMAIL_DAILY_WINDOW_MS,
      max:       GUEST_EMAIL_DAILY_CAP,
    })
    if (!withinDailyCap) continue
    await sendTransactionalEmail({
      to:          to.email,
      subject:     message.subject,
      html:        await renderEmailMessage(message, lang, baseUrl),
      template:    'guest_event_updated',
      meta:        { eventId },
      admissionId: to.admissionId,
    })
  }
}

/** Fire-and-forget: tell every guest who has a place what changed. */
export function notifyGuestsOfEventUpdate(eventId: string, change: EventChange | null): void {
  if (change === null) return
  notify(eventId, change).catch(err => { console.error('Failed to notify guests of event update:', err) })
}
