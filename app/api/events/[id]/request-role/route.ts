import { auth } from '@clerk/nextjs/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getCallerProfile } from '@/lib/supabase/guards'
import { isRoleWindowClosed } from '@/lib/events/role-cutoff'
import { alertAdminsRoleGivenUp } from '@/lib/server/role-give-up'
import { revokeRoleAdmission } from '@/lib/server/tickets/role-admission'

/**
 * Machine-readable failure discriminants (2608-DEV-749), mirroring the
 * AttendFailureCode pattern from /api/events/[id]/attend that the popup already
 * reads via `ApiError.code`. The client switches on these, never on `error`,
 * which is English developer copy.
 */
export type RoleRequestFailureCode =
  | 'role_window_closed'   // past the cutoff, and the caller is not an admin
  | 'already_requested'    // caller already holds a pending/approved row here
  | 'slot_filled'          // somebody else already holds this role
  | 'state_changed'        // the row moved under us between read and write
  | 'nothing_to_cancel'    // no pending/approved row of the caller's to cancel
  | 'event_cancelled'      // the event was cancelled (2611-DEV-824); admins too

type SupabaseLike = ReturnType<typeof createServiceClient>

/**
 * Shared gate for POST and DELETE: admins act at any time, everyone else is
 * bound by the 60-minute window. Returns a Response to send, or null to carry
 * on.
 */
async function guardRoleWindow(
  supabase: SupabaseLike,
  eventId: string,
  role: string,
  action: 'request' | 'withdraw',
): Promise<Response | null> {
  // Withdrawing is always allowed to admins, so it needs no event read.
  if (role === 'admin' && action === 'withdraw') return null

  const { data: event } = await supabase
    .from('calendar_events')
    .select('start_time, cancelled_at')
    .eq('id', eventId)
    .single()

  if (!event) return Response.json({ error: 'Event not found' }, { status: 404 })
  // 2611-DEV-824: no new role sign-ups on a cancelled event, admins included
  // (#821). Withdrawing stays possible.
  if (action === 'request' && event.cancelled_at) {
    return Response.json({ error: 'Event has been cancelled', code: 'event_cancelled' }, { status: 409 })
  }
  if (role === 'admin') return null
  if (isRoleWindowClosed(event.start_time)) {
    return Response.json(
      { error: 'Role sign-ups are closed for this event', code: 'role_window_closed' },
      { status: 403 },
    )
  }
  return null
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: event_id } = await params
  const { userId } = await auth()
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  const supabase = createServiceClient()
  const profile = await getCallerProfile(userId, supabase)
  if (!profile) return Response.json({ error: 'Profile not found' }, { status: 404 })

  // Guests cannot request roles
  if (profile.role === 'guest') {
    return Response.json({ error: 'Forbidden' }, { status: 403 })
  }

  const closed = await guardRoleWindow(supabase, event_id, profile.role, 'request')
  if (closed) return closed

  const { role_label, note } = await req.json()
  if (!role_label) return Response.json({ error: 'role_label required' }, { status: 400 })

  // Guard: reject if slot is already filled
  const { data: slotRequests, error: slotError } = await supabase
    .from('event_role_requests')
    .select('status')
    .eq('event_id', event_id)
    .eq('role_label', role_label)
    .eq('status', 'approved')
    .maybeSingle()

  // Log the whole driver error, not just `.message` (2608-DEV-751). A
  // PostgrestError carries `code`/`details`/`hint`, and those are what identify
  // an infrastructure fault: when production was missing the `cancelled_*`
  // columns, the PGRST204 reached no log and the failure surfaced only as a
  // generic "please try again" toast.
  if (slotError) {
    console.error('[request-role] slot-filled lookup failed:', slotError)
    return Response.json({ error: slotError.message }, { status: 500 })
  }
  if (slotRequests) {
    return Response.json(
      { error: 'This role is already filled', code: 'slot_filled' },
      { status: 409 },
    )
  }

  // UNIQUE (event_id, profile_id) means one row per member per event, so a
  // member re-requesting after a cancel or a deny has to UPDATE that row rather
  // than insert a second one. Explicit branches, deliberately not a blanket
  // upsert: an upsert would knock an already-approved row back to 'pending'.
  const { data: existing, error: existingError } = await supabase
    .from('event_role_requests')
    .select('id, status')
    .eq('event_id', event_id)
    .eq('profile_id', profile.id)
    .maybeSingle()

  if (existingError) {
    console.error('[request-role] existing-row lookup failed:', existingError)
    return Response.json({ error: existingError.message }, { status: 500 })
  }

  if (existing) {
    if (existing.status === 'pending' || existing.status === 'approved') {
      return Response.json(
        { error: 'You already have a request for this event', code: 'already_requested' },
        { status: 409 },
      )
    }

    // Revive a denied/cancelled row. The `.in('status', ...)` is a PRECONDITION
    // re-checked at write time, not decoration: `.eq('id', ...)` alone is a
    // read-then-write race that loses data — a member reviving their denied row
    // while an admin approves it would clobber 'approved' back to 'pending',
    // and idx_event_role_requests_one_approved_per_slot would not catch it
    // (it only guards approved-vs-approved).
    const { data: revived, error: reviveError } = await supabase
      .from('event_role_requests')
      .update({
        status: 'pending',
        role_label,
        note: note ?? null,
        cancelled_at: null,
        cancelled_by: null,
      })
      .eq('id', existing.id)
      .in('status', ['denied', 'cancelled'])
      .select()
      .maybeSingle()

    if (reviveError) {
      console.error('[request-role] revive update failed:', reviveError)
      return Response.json({ error: reviveError.message }, { status: 500 })
    }
    if (!revived) {
      // Zero rows means the state moved under us. Never retry silently.
      return Response.json(
        { error: 'This request changed while you were acting on it', code: 'state_changed' },
        { status: 409 },
      )
    }
    return Response.json(revived, { status: 200 })
  }

  const { data, error } = await supabase
    .from('event_role_requests')
    .insert({ event_id, profile_id: profile.id, role_label, note: note ?? null })
    .select()
    .single()

  if (error) {
    // Unique constraint — a concurrent request beat us to the insert.
    if (error.code === '23505') {
      return Response.json(
        { error: 'You already have a request for this event', code: 'already_requested' },
        { status: 409 },
      )
    }
    console.error('[request-role] insert failed:', error)
    return Response.json({ error: error.message }, { status: 500 })
  }

  return Response.json(data, { status: 201 })
}

/**
 * Member self-withdraw — for pending AND approved rows since 2608-DEV-749.
 * Giving up an approved role alerts the admins (2611-DEV-877).
 *
 * The hard DELETE is gone: cancelling is a soft status move, which is what makes
 * the audit trail and the revive branch above coherent. It is also what stopped
 * this route lying — it used to answer `{cancelled: true}` 200 even when its
 * `.eq('status','pending')` filter matched zero rows, so an approved holder saw
 * a success toast and nothing changed.
 */
export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: event_id } = await params
  const { userId } = await auth()
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  const supabase = createServiceClient()
  const profile = await getCallerProfile(userId, supabase)
  if (!profile) return Response.json({ error: 'Profile not found' }, { status: 404 })

  // The cutoff binds withdrawals too — it was client-only before (`disabledCancel`),
  // so a crafted request could free a slot minutes before the event started.
  const closed = await guardRoleWindow(supabase, event_id, profile.role, 'withdraw')
  if (closed) return closed

  // Two conditional UPDATEs, no read-then-write: each `.eq('status', ...)` is a
  // precondition evaluated at write time. Pending first, then approved, so the
  // route knows which it cancelled (2611-DEV-877) and an admin can be told when
  // a held role reopens. The only race left is an admin revoking an approved
  // role between the two, which answers nothing_to_cancel: true, it is gone.
  const stamp = {
    status: 'cancelled' as const,
    cancelled_at: new Date().toISOString(),
    cancelled_by: profile.id,
  }
  const cancel = (from: 'pending' | 'approved') => supabase
    .from('event_role_requests')
    .update(stamp)
    .eq('event_id', event_id)
    .eq('profile_id', profile.id)
    .eq('status', from)
    .select('id, role_label')
    .maybeSingle()

  let { data, error } = await cancel('pending')
  let gaveUp = false
  if (!error && !data) {
    ;({ data, error } = await cancel('approved'))
    gaveUp = data !== null
  }

  if (error) {
    console.error('[request-role] cancel update failed:', error)
    return Response.json({ error: error.message }, { status: 500 })
  }
  if (!data) {
    return Response.json(
      { error: 'No active role request to cancel', code: 'nothing_to_cancel' },
      { status: 404 },
    )
  }

  // A held role reopened: its place goes with it (2612-DEV-926), and the admins
  // are told. Neither fails the cancel.
  if (gaveUp) {
    await revokeRoleAdmission(supabase, { eventId: event_id, profileId: profile.id, actorId: null })
    await alertAdminsRoleGivenUp(supabase, { eventId: event_id, profileId: profile.id, roleLabel: data.role_label })
  }

  return Response.json({ cancelled: true, id: data.id })
}
