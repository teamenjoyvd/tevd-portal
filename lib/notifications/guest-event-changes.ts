// ── lib/notifications/guest-event-changes.ts ─────────────────────────────
// Non-blocking notification helpers for the event-change/cancel guest
// lifecycle. Always call without await — a failing email must never block
// the admin request. Mirrors lib/notifications/share-events.ts.

import * as React from 'react'
import { createServiceClient } from '@/lib/supabase/service'
import { sendTransactionalEmail } from '@/lib/email/send'
import { renderEmailTemplate } from '@/lib/email/templates/render'
import { GuestEventUpdatedEmail, type ChangedField } from '@/lib/email/templates/GuestEventUpdatedEmail'
import { consumeEmailCap } from '@/lib/rate-limit'
import { formatDateTime } from '@/lib/format'

type Lang = 'en' | 'bg'

// Same daily cap shape as lib/actions/guest-registration.ts's
// GUEST_EMAIL_DAILY_CAP — keeps admin-triggered notification email volume
// under the same per-recipient abuse guard as guest self-service sends.
const GUEST_EMAIL_DAILY_CAP = 10
const GUEST_EMAIL_DAILY_WINDOW_MS = 24 * 60 * 60 * 1000

// Fields whose change on an admin edit is worth notifying registered guests
// about. Kept in sync with the `allowed` PATCH fields in
// app/api/admin/calendar/[id]/route.ts (only the subset relevant to a guest
// actually attending).
export const TRACKED_FIELDS = ['start_time', 'end_time', 'meeting_url'] as const
export type TrackedField = (typeof TRACKED_FIELDS)[number]

export type DiffableEvent = {
  start_time:  string
  end_time:    string
  meeting_url: string | null
}

function formatFieldValue(field: TrackedField, value: string | null): string {
  if (value == null || value === '') return '—'
  if (field === 'start_time' || field === 'end_time') return formatDateTime(value)
  return value
}

/** Diffs the tracked fields of an event update. Empty array = no notifiable change. */
export function diffEventFields(prev: DiffableEvent, next: DiffableEvent): ChangedField[] {
  const changed: ChangedField[] = []
  for (const field of TRACKED_FIELDS) {
    // '' and null both format to '—' and mean "unset" — treat them as equal
    // so a null<->'' round-trip doesn't produce a spurious "— → —" email
    // (matches the `?? ''` equality AdminCalendarClient.hasTrackedChange uses).
    const oldRaw = prev[field] === '' ? null : prev[field]
    const newRaw = next[field] === '' ? null : next[field]
    if (oldRaw === newRaw) continue
    changed.push({
      field,
      oldValue: formatFieldValue(field, oldRaw),
      newValue: formatFieldValue(field, newRaw),
    })
  }
  return changed
}

type Recipient = { email: string; name: string; lang: Lang }

async function resolveActiveRecipients(eventId: string): Promise<{ eventTitle: string; recipients: Recipient[] } | null> {
  const supabase = createServiceClient()

  const { data: event } = await supabase
    .from('calendar_events')
    .select('title')
    .eq('id', eventId)
    .single()

  if (!event) return null

  // Member registrations (2608-DEV-705) carry expires_at NULL, so a bare
  // `.gt('expires_at', …)` drops them silently — they are never "active".
  const now = new Date().toISOString()
  const { data: regs } = await supabase
    .from('guest_registrations')
    .select('email, name, lang')
    .eq('event_id', eventId)
    .is('cancelled_at', null)
    .or(`expires_at.is.null,expires_at.gt.${now}`)

  // 2611-DEV-907: a place booked as a ticket admission is a registration too.
  // Guests only (no holder profile), like the member rule above.
  const { data: places } = await supabase
    .from('ticket_admissions')
    .select('attendee_email, attendee_name, ticket_passes!inner(holder_email, holder_profile_id)')
    .eq('event_id', eventId)
    .is('cancelled_at', null)
    .neq('status', 'revoked')

  const seen = new Set<string>()
  const recipients: Recipient[] = []
  const push = (email: string | null, name: string, lang: Lang) => {
    if (!email) return
    const key = email.trim().toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    recipients.push({ email, name, lang })
  }
  // Member rows have email NULL — their address lives on profiles, and
  // delivering to them is 2608-DEV-707's job, not this helper's.
  for (const r of regs ?? []) push(r.email, r.name, r.lang === 'bg' ? 'bg' : 'en')
  for (const a of places ?? []) {
    if (a.ticket_passes.holder_profile_id !== null) continue
    push(a.attendee_email ?? a.ticket_passes.holder_email, a.attendee_name, 'bg')
  }

  return { eventTitle: event.title, recipients }
}

/** Fire-and-forget: notify all active guest registrants that tracked event fields changed. */
export function notifyGuestsOfEventUpdate(eventId: string, changedFields: ChangedField[]): void {
  if (changedFields.length === 0) return

  resolveActiveRecipients(eventId)
    .then(async ctx => {
      if (!ctx) return
      for (const recipient of ctx.recipients) {
        const withinDailyCap = await consumeEmailCap({
          recipient: recipient.email,
          windowMs:  GUEST_EMAIL_DAILY_WINDOW_MS,
          max:       GUEST_EMAIL_DAILY_CAP,
        })
        if (!withinDailyCap) continue

        const html = await renderEmailTemplate(
          React.createElement(GuestEventUpdatedEmail, {
            guestName:  recipient.name,
            eventTitle: ctx.eventTitle,
            changedFields,
            lang:       recipient.lang,
          }),
        )
        const subject = recipient.lang === 'bg'
          ? `Промяна в детайлите на ${ctx.eventTitle}`
          : `Details changed for ${ctx.eventTitle}`

        await sendTransactionalEmail({
          to:       recipient.email,
          subject,
          html,
          template: 'guest_event_updated',
          meta:     { eventId },
        })
      }
    })
    .catch(err => { console.error('Failed to notify guests of event update:', err) })
}
