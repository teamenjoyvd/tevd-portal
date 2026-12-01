import { auth } from '@clerk/nextjs/server'
import { hidesCancelled, showCancelledEvents } from '@/lib/server/site-settings'
import { createServiceClient } from '@/lib/supabase/service'
import { createClient } from '@/lib/supabase/server'
import { getCallerProfile } from '@/lib/supabase/guards'
import { canSeeMeetingUrl, isTicketedEvent, sharedMeetingUrl } from '@/lib/server/meeting-url-visibility'
import { ServerTiming } from '@/lib/server-timing'
import { getViewerTicket } from '@/lib/server/tickets/viewer'

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
  // Segments in the Server-Timing header (2608-DEV-763).
  const t = new ServerTiming()
  return t.apply(await handle(t, (await params).id))
}

async function handle(t: ServerTiming, id: string): Promise<Response> {
  const { userId } = await t.time('auth', () => auth())

  // Unauthenticated — guest view, no slot data, no meeting_url
  if (!userId) {
    const supabase = await createClient()
    const { data: event, error } = await t.time('event', () =>
      supabase.from('calendar_events').select('*').eq('id', id).single())
    if (error?.code === 'PGRST116') return Response.json({ error: 'Not found' }, { status: 404 })
    if (error) return Response.json({ error: error.message }, { status: 500 })
    const service = createServiceClient()
    // 2612-DEV-968: a hidden cancelled event is not found, as in the listings.
    if (hidesCancelled(event.cancelled_at, 'guest', await showCancelledEvents(service))) {
      return Response.json({ error: 'Not found' }, { status: 404 })
    }
    const ticketed = await t.time('ticketed', () => isTicketedEvent(service, event))
    // 2611-DEV-855: price and what is on sale, so the popup can say Buy or Register.
    const ticket = ticketed ? await t.time('ticket', () => getViewerTicket(service, event, null)) : null
    return Response.json({ ...event, meeting_url: null, role_slots: [], caller_registration: null, ticketed, ticket })
  }

  const supabase = createServiceClient()

  const callerProfile = await t.time('profile', () => getCallerProfile(userId, supabase))
  if (!callerProfile) return Response.json({ error: 'Profile not found' }, { status: 404 })

  const { data: event, error } = await t.time('event', () =>
    supabase.from('calendar_events').select('*').eq('id', id).single())
  if (error?.code === 'PGRST116') return Response.json({ error: 'Not found' }, { status: 404 })
  if (error) return Response.json({ error: error.message }, { status: 500 })
  if (hidesCancelled(event.cancelled_at, callerProfile.role, await showCancelledEvents(supabase))) {
    return Response.json({ error: 'Not found' }, { status: 404 })
  }

  const ticketed = await t.time('ticketed', () => isTicketedEvent(supabase, event))
  // 2611-DEV-855: the caller's own ticket state (admitted, pass entries left).
  const ticket = ticketed ? await t.time('ticket', () => getViewerTicket(supabase, event, callerProfile.id)) : null

  // Guests never see role section
  if (callerProfile.role === 'guest') {
    return Response.json({ ...event, meeting_url: null, role_slots: [], caller_registration: null, ticketed, ticket })
  }

  // Fetch all slots for this event
  const { data: slots } = await t.time('slots', () =>
    supabase.from('event_role_slots').select('role_label').eq('event_id', id))

  // Fetch all requests for this event — chronological order required for pending_profiles
  const { data: allRequests } = await t.time('requests', () => supabase
    .from('event_role_requests')
    .select('id, role_label, status, profile_id, profile:profiles!profile_id(first_name, last_name)')
    .eq('event_id', id)
    .order('created_at', { ascending: true }))

  const requests = allRequests ?? []

  // Group requests by role_label once — O(R) — to avoid O(S×R) filter-inside-map
  const requestsByRole = requests.reduce((acc, r) => {
    if (!acc[r.role_label]) acc[r.role_label] = []
    acc[r.role_label].push(r)
    return acc
  }, {} as Record<string, typeof requests>)

  const role_slots = (slots ?? []).map(slot => {
    const slotRequests = requestsByRole[slot.role_label] ?? []
    const approvedReq = slotRequests.find(r => r.status === 'approved')
    const pendingReqs = slotRequests.filter(r => r.status === 'pending')
    // A cancelled row is history, not "your request" (2608-DEV-749) — surfacing
    // it would keep rendering the withdrawn slot as the caller's and block them
    // from claiming another. `denied` still surfaces, exactly as before.
    const callerReq = slotRequests.find(
      r => r.profile_id === callerProfile.id && r.status !== 'cancelled',
    ) ?? null

    let status: 'open' | 'contested' | 'filled'
    if (approvedReq) {
      status = 'filled'
    } else if (pendingReqs.length > 0) {
      status = 'contested'
    } else {
      status = 'open'
    }

    // All authenticated non-guest callers see the approved occupant name
    const assigned_profile = approvedReq
      ? (approvedReq.profile as { first_name: string | null; last_name: string | null } | null)
      : null

    // Pending requesters in chronological order — profile_id included for stable React key
    const pending_profiles = pendingReqs.map(r => {
      const profile = r.profile as { first_name: string | null; last_name: string | null } | null
      return profile ? { profile_id: r.profile_id, ...profile } : null
    }).filter((p): p is { profile_id: string; first_name: string | null; last_name: string | null } => p !== null)

    return {
      role_label: slot.role_label,
      status,
      assigned_profile,
      pending_profiles,
      caller_request: callerReq
        ? { id: callerReq.id, status: callerReq.status, role_label: callerReq.role_label }
        : null,
    }
  })

  // Caller's own active registration — looked up only when the event is open
  // for guest sharing (the only case the gate below can restrict visibility),
  // and folded into this response so the popup can render attend state
  // without a second round-trip.
  // 2612-DEV-926: registrations are ticket admissions held under the profile.
  let caller_registration: { id: string; status: string } | null = null
  if (event.allow_guest_registration === true) {
    const { data: reg } = await t.time('registration', () => supabase
      .from('ticket_admissions')
      .select('id, status, ticket_passes!inner(holder_profile_id)')
      .eq('event_id', id)
      .eq('ticket_passes.holder_profile_id', callerProfile.id)
      .in('status', ['pending_zoom', 'active'])
      .order('created_at')
      .limit(1)
      .maybeSingle())
    caller_registration = reg === null ? null : { id: reg.id, status: reg.status }
  }

  const meeting_url = canSeeMeetingUrl({
    role: callerProfile.role,
    allowGuestRegistration: event.allow_guest_registration === true,
    hasActiveRegistration: caller_registration !== null,
  })
    ? await t.time('meeting_url', () => sharedMeetingUrl(supabase, event))
    : null

  return Response.json({ ...event, meeting_url, role_slots, caller_registration, ticketed, ticket })
}
