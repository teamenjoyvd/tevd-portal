import { auth } from '@clerk/nextjs/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getCallerContext } from '@/lib/supabase/guards'
import { diffEventFields, notifyGuestsOfEventUpdate, type DiffableEvent } from '@/lib/notifications/guest-event-changes'

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const { userId } = await auth()
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const supabase = createServiceClient()
  const ctx = await getCallerContext(userId, supabase, 'admin')
  if (ctx.guard) return ctx.guard

  const body = await req.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return Response.json({ error: 'Invalid or empty request body' }, { status: 400 })
  }

  const allowed = [
    'title', 'description', 'start_time', 'end_time', 'category',
    'event_type', 'meeting_url', 'location', 'access_roles', 'available_roles',
    'allow_guest_registration', 'guest_capacity', 'week_number',
    'reminders_enabled',
  ]
  const update: Record<string, unknown> = {}
  for (const key of allowed) {
    if (key in body) update[key] = body[key]
  }

  if (Object.keys(update).length === 0) {
    return Response.json({ error: 'No valid fields provided for update' }, { status: 400 })
  }

  // Guard: prevent removing a label that has active (pending/approved) requests.
  // Slot add/remove mechanics are handled atomically by the DB trigger
  // trg_sync_event_role_slots on calendar_events.available_roles.
  if ('available_roles' in update) {
    const newRoles = (update.available_roles as string[]) ?? []

    const { data: currentSlots, error: fetchSlotsError } = await supabase
      .from('event_role_slots')
      .select('role_label')
      .eq('event_id', id)

    if (fetchSlotsError) return Response.json({ error: fetchSlotsError.message }, { status: 500 })

    const existingLabels = new Set((currentSlots ?? []).map(s => s.role_label))
    const newLabels = new Set(newRoles)
    const removedLabels = [...existingLabels].filter(l => !newLabels.has(l))

    if (removedLabels.length > 0) {
      const { data: activeRequests, error: fetchRequestsError } = await supabase
        .from('event_role_requests')
        .select('role_label')
        .eq('event_id', id)
        .in('role_label', removedLabels)
        .in('status', ['pending', 'approved'])

      if (fetchRequestsError) return Response.json({ error: fetchRequestsError.message }, { status: 500 })

      if (activeRequests && activeRequests.length > 0) {
        const blocked = [...new Set(activeRequests.map(r => r.role_label))]
        return Response.json(
          { error: `Cannot remove role(s) with active requests: ${blocked.join(', ')}` },
          { status: 409 }
        )
      }
    }
  }

  // Fetch the pre-update row for the diff-notify below — must happen before
  // the update call so "prev" actually reflects the pre-change state.
  const { data: prevRow, error: prevRowError } = await supabase
    .from('calendar_events')
    .select('start_time, end_time, meeting_url')
    .eq('id', id)
    .single()
  if (prevRowError) console.error('Failed to fetch pre-update event row, skipping guest notify:', prevRowError)

  const { data, error } = await supabase.from('calendar_events').update(update).eq('id', id).select().single()
  if (error) return Response.json({ error: error.message }, { status: 500 })

  // Notify active guest registrants of tracked-field changes — fire-and-forget,
  // must not block this response.
  if (prevRow) {
    const nextRow: DiffableEvent = {
      start_time:  data.start_time,
      end_time:    data.end_time,
      meeting_url: data.meeting_url ?? null,
    }
    const changedFields = diffEventFields(prevRow as DiffableEvent, nextRow)
    notifyGuestsOfEventUpdate(id, changedFields)
  }

  return Response.json(data)
}

/**
 * The one cancel action (2611-DEV-827, epic #821): `cancel_event` deletes an
 * event nobody is attached to and otherwise marks it cancelled. The
 * event-cancellations job then tells everyone attached and runs the ticket
 * consequences; this route sends nothing itself.
 */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const { userId } = await auth()
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const supabase = createServiceClient()
  const ctx = await getCallerContext(userId, supabase, 'admin')
  if (ctx.guard) return ctx.guard

  const { data: outcome, error } = await supabase.rpc('cancel_event', { p_event_id: id, p_source: 'admin' })
  if (error) return Response.json({ error: error.message }, { status: 500 })
  if (outcome === 'not_found') return Response.json({ error: 'Event not found' }, { status: 404 })
  return Response.json({ outcome, deleted: outcome === 'deleted' })
}
