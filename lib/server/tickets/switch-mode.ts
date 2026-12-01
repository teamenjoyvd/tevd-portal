import type { createServiceClient } from '@/lib/supabase/service'
import { ticketErrorCode, type TicketErrorCode } from './errors'
import type { AttendMode } from './flow'
import { emailJoinLink } from './link-email'
import type { TicketAdmission } from './redeem'
import type { ZoomPort } from './zoom-port'

type ServiceClient = ReturnType<typeof createServiceClient>
type Deps = { supabase: ServiceClient; zoom: ZoomPort }

export type SwitchResult =
  | { ok: true; row: TicketAdmission }
  | { ok: false; code: TicketErrorCode | 'zoom_failed' | 'failed' }

const refused = (error: { code?: string }): SwitchResult => ({ ok: false, code: ticketErrorCode(error) ?? 'failed' })

/**
 * 2612-DEV-958: the attendee moves their own place between online and in person.
 * The old mode stays until Zoom has answered:
 * - to online: the database checks first, then Zoom registers, then the switch
 *   is written with the new link. A refusal at that point cancels the new registrant.
 * - to in person: the switch is written first (it takes the seat under the
 *   capacity lock), then Zoom cancels the old registrant. If Zoom refuses, the
 *   row goes back to online with its old link.
 * The caller checks who holds the place. Emails the new link or ticket.
 */
export async function switchAdmissionMode(deps: Deps, row: TicketAdmission, to: AttendMode, email: string | null): Promise<SwitchResult> {
  const result = to === 'online' ? await toOnline(deps, row, email) : await toInPerson(deps, row)
  if (!result.ok) return result
  const { error } = await deps.supabase.from('ticket_audit').insert({
    actor_profile_id: null,
    action: 'switch_admission_mode',
    admission_id: row.id,
    before: { mode: row.mode },
    after: { mode: to },
  })
  if (error) console.error('[tickets] switch audit', error.code)
  await emailJoinLink(result.row)
  return result
}

async function toOnline({ supabase, zoom }: Deps, row: TicketAdmission, email: string | null): Promise<SwitchResult> {
  const args = { p_admission_id: row.id, p_mode: 'online', p_email: email, p_zoom_ref: null, p_join_link: null }
  const check = await supabase.rpc('switch_admission_mode', { ...args, p_check_only: true })
  if (check.error) return refused(check.error)

  const { data: event, error: eventError } = await supabase
    .from('calendar_events')
    .select('source, zoom_event_ref')
    .eq('id', row.event_id)
    .maybeSingle()
  if (eventError) throw eventError
  const usesZoom = event !== null && (event.source === 'zoom' || event.zoom_event_ref !== null)
  if (!usesZoom) {
    const { data, error } = await supabase.rpc('switch_admission_mode', { ...args, p_check_only: false })
    return error ? refused(error) : { ok: true, row: data }
  }

  const address = (email ?? row.attendee_email ?? '').trim().toLowerCase()
  let registration
  try {
    registration = await zoom.register({ eventId: row.event_id, admissionId: row.id, name: row.attendee_name, email: address })
  } catch (err) {
    console.error('[tickets] switch: Zoom registration failed', row.id, err instanceof Error ? err.name : 'error')
    return { ok: false, code: 'zoom_failed' }
  }
  const { data, error } = await supabase.rpc('switch_admission_mode', {
    ...args,
    p_zoom_ref: registration.ref,
    p_join_link: registration.joinLink,
    p_check_only: false,
  })
  if (!error) return { ok: true, row: data }

  // Refused after Zoom said yes (a seat went meanwhile). Zoom registers once per
  // address, so the ref may belong to a live place: cancel only an orphan.
  const { count, error: liveError } = await supabase
    .from('ticket_admissions')
    .select('id', { count: 'exact', head: true })
    .eq('event_id', row.event_id)
    .eq('zoom_ref', registration.ref)
    .in('status', ['pending_zoom', 'active'])
  if (liveError) throw liveError
  if (count === 0) {
    try {
      await zoom.cancel({ eventId: row.event_id, ref: registration.ref })
    } catch (err) {
      console.error('[tickets] switch: Zoom cancel of an orphan failed', row.id, err instanceof Error ? err.name : 'error')
    }
  }
  return refused(error)
}

async function toInPerson({ supabase, zoom }: Deps, row: TicketAdmission): Promise<SwitchResult> {
  const { data, error } = await supabase.rpc('switch_admission_mode', {
    p_admission_id: row.id,
    p_mode: 'in_person',
    p_email: null,
    p_zoom_ref: null,
    p_join_link: null,
    p_check_only: false,
  })
  if (error) return refused(error)
  if (data.zoom_ref === null) return { ok: true, row: data }

  try {
    await zoom.cancel({ eventId: row.event_id, ref: data.zoom_ref })
  } catch (err) {
    console.error('[tickets] switch: Zoom cancel failed', row.id, err instanceof Error ? err.name : 'error')
    // Back to the place they had: same link, same registrant.
    const { error: undoError } = await supabase
      .from('ticket_admissions')
      .update({
        mode: 'online',
        status: row.status,
        zoom_join_link: row.zoom_join_link,
        device_token_hash: row.device_token_hash,
        device_claimed_at: row.device_claimed_at,
      })
      .eq('id', row.id)
      .eq('mode', 'in_person')
      .eq('zoom_ref', data.zoom_ref)
    if (undoError) throw undoError
    return { ok: false, code: 'zoom_failed' }
  }
  const { data: done, error: doneError } = await supabase
    .from('ticket_admissions')
    .update({ zoom_ref: null })
    .eq('id', row.id)
    .eq('zoom_ref', data.zoom_ref)
    .select()
    .maybeSingle()
  if (doneError) throw doneError
  return { ok: true, row: done ?? { ...data, zoom_ref: null } }
}
