import type { createServiceClient } from '@/lib/supabase/service'
import { notifySharerOfCancellation } from '@/lib/notifications/share-events'
import { createZoomPort } from '@/lib/server/zoom/port'
import { getTicketFlow, onlineWindow, type AttendMode } from '@/lib/server/tickets/flow'
import { placeFree } from '@/lib/server/tickets/free-registration'
import { resolveShareLink } from '@/lib/server/tickets/share'
import { revokeAdmission } from '@/lib/server/tickets/admin'

type ServiceClient = ReturnType<typeof createServiceClient>

/**
 * 2612-DEV-926: a member's one tap. It is a free registration like anyone
 * else's, written to ticket_admissions under the member's profile, so the
 * popup, hub, invites and stats see it with every other place.
 *
 * Why a code and not a sentence (2608-DEV-733): the client picks its localized
 * copy from `code`; `error` is English, for logs.
 */
export type AttendFailureCode =
  | 'guest_role'
  | 'not_found'
  | 'not_open'
  | 'event_ended'
  | 'event_cancelled'
  | 'event_full'
  | 'no_email'
  | 'write_failed'

export type AttendMemberResult =
  /** `emailed`: a confirmation (join link or ticket) is on its way. */
  | { success: true; admissionId: string; mode: AttendMode; ready: boolean; emailed: boolean }
  | { success: false; code: AttendFailureCode; error: string }

export type AttendMemberParams = {
  eventId: string
  profileId: string
  profileRole: string
  profileName: string
  /** The member's verified sign-in address, else their contact email; null when neither. */
  email: string | null
  shareToken?: string
}

const failure = (code: AttendFailureCode, error: string): AttendMemberResult => ({ success: false, code, error })

export async function attendEvent(supabase: ServiceClient, params: AttendMemberParams): Promise<AttendMemberResult> {
  const { eventId, profileId, profileRole, profileName, email, shareToken } = params
  if (profileRole === 'guest') return failure('guest_role', 'Guests cannot use member attend.')

  const flow = await getTicketFlow(supabase, eventId)
  if (flow === null) return failure('not_found', 'Event not found.')
  if (flow.event.cancelled) return failure('event_cancelled', 'This event has been cancelled.')
  if (flow.kind !== 'free') return failure('not_open', 'Registration is not available for this event.')
  if (onlineWindow(flow.event) === 'over') return failure('event_ended', 'This event has already ended.')

  // Online needs an address for Zoom; without one, a room place if there is one.
  const mode: AttendMode | null =
    email === null ? (flow.event.modes.includes('in_person') ? 'in_person' : null) : null
  if (email === null && mode === null) return failure('no_email', 'An online place needs an email address.')

  const shareLinkId = await resolveShareLink(supabase, eventId, shareToken)
  const r = await placeFree(supabase, {
    eventId,
    name: profileName === '' ? (email ?? 'Member') : profileName,
    email,
    profileId,
    mode,
    shareLinkId,
    kind: 'register',
  })
  if (!r.ok) {
    if (r.code === 'full') return failure('event_full', 'This event is full.')
    if (r.code === 'cancelled') return failure('event_cancelled', 'This event has been cancelled.')
    if (r.code === 'outside_window') return failure('event_ended', 'This event has already ended.')
    if (r.code === 'not_ticketed' || r.code === 'not_covered') return failure('not_open', 'Registration is not available for this event.')
    return failure('write_failed', 'Could not attend. Please try again.')
  }
  // placeFree returns the place for a member, new or held already.
  if (r.admissionId === null) return failure('write_failed', 'Could not attend. Please try again.')
  return { success: true, admissionId: r.admissionId, mode: r.mode, ready: r.ready, emailed: r.ready && email !== null }
}

// -- Cancel ---------------------------------------------------------------------

export type CancelMemberResult =
  | { success: true }
  | { success: false; error: string }

/**
 * "Can't attend": ends the member's own registered place or request for the
 * event. A role holder's place is withdrawn with the role, not here.
 * Idempotent: nothing live is a success once something was there.
 */
export async function cancelMemberRegistration(
  supabase: ServiceClient,
  params: { eventId: string; profileId: string },
): Promise<CancelMemberResult> {
  const { data, error } = await supabase
    .from('ticket_admissions')
    .select('id, status, attendee_name, share_link_id, ticket_passes!inner(holder_profile_id)')
    .eq('event_id', params.eventId)
    .eq('ticket_passes.holder_profile_id', params.profileId)
    .eq('admitted_via', 'registration')
  if (error) return { success: false, error: 'Could not cancel. Please try again.' }
  if (data.length === 0) return { success: false, error: 'Not registered for this event.' }

  try {
    for (const row of data) {
      if (row.status === 'waitlisted') {
        const { error: updateError } = await supabase
          .from('ticket_admissions')
          .update({ status: 'revoked', cancelled_at: new Date().toISOString(), cancelled_by: null })
          .eq('id', row.id)
          .eq('status', 'waitlisted')
        if (updateError) throw updateError
      } else if (row.status === 'pending_zoom' || row.status === 'active') {
        await revokeAdmission({ supabase, zoom: createZoomPort(supabase), adminId: null }, row.id)
      } else {
        continue
      }
      if (row.share_link_id) notifySharerOfCancellation(row.share_link_id, row.attendee_name ?? 'A member')
    }
  } catch (err) {
    console.error('[attend] cancel', err instanceof Error ? err.name : 'error')
    return { success: false, error: 'Could not cancel. Please try again.' }
  }
  return { success: true }
}
