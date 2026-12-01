import type { createServiceClient } from '@/lib/supabase/service'
import { isTicketedEvent } from '@/lib/server/meeting-url-visibility'
import { fromSofiaLocalInput, toSofiaLocalInput } from '@/lib/format'

type ServiceClient = ReturnType<typeof createServiceClient>

export type AttendMode = 'online' | 'in_person'

/**
 * 2612-DEV-926: online when the event has Zoom or a meeting URL; in person when
 * it has a location or a seat limit. Neither: in person. Online first, since
 * most events are webinars. approve_event_role_request uses the same signals.
 */
export function attendModes(e: {
  source: string; zoom_event_ref: string | null; meeting_url: string | null
  location: string | null; in_person_capacity: number | null; guest_capacity: number | null
}): AttendMode[] {
  const online = e.source === 'zoom' || e.zoom_event_ref !== null || (e.meeting_url ?? '').trim() !== ''
  const room = (e.location ?? '').trim() !== '' || e.in_person_capacity !== null || e.guest_capacity !== null
  return online && room ? ['online', 'in_person'] : online ? ['online'] : ['in_person']
}

export type TicketFlow = {
  event: {
    id: string; title: string; start_time: string; end_time: string; cancelled: boolean
    /** 2612-DEV-926: how a free registration can attend, preferred first; never empty. */
    modes: AttendMode[]
  }
  /** Decided by the products, never by the weekday. */
  kind: 'free' | 'code' | 'closed'
  selling: boolean
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** null: not a ticketed event, so today's guest flow applies. */
export async function getTicketFlow(supabase: ServiceClient, eventId: string): Promise<TicketFlow | null> {
  if (!UUID.test(eventId)) return null
  const { data: event, error } = await supabase
    .from('calendar_events')
    .select('id, title, start_time, end_time, source, series_key, allow_guest_registration, tickets_cancelled_at, cancelled_at, zoom_event_ref, meeting_url, location, in_person_capacity, guest_capacity')
    .eq('id', eventId)
    .maybeSingle()
  if (error) throw error
  if (event === null || !(await isTicketedEvent(supabase, event))) return null

  const { data, error: productsError } = await supabase.from('ticket_products').select('kind, active, event_id, series_key')
  if (productsError) throw productsError
  const products = data.filter((p) => p.event_id === event.id || (p.series_key !== null && p.series_key === event.series_key))
  const paid = products.filter((p) => p.kind !== 'free_registration')
  const selling = paid.some((p) => p.active)
  return {
    event: {
      id: event.id,
      title: event.title,
      start_time: event.start_time,
      end_time: event.end_time,
      // 2611-DEV-824: a cancelled event counts like a cancelled ticket session.
      cancelled: event.tickets_cancelled_at !== null || Boolean(event.cancelled_at),
      modes: attendModes(event),
    },
    kind: products.some((p) => p.kind === 'free_registration' && p.active) ? 'free'
      // 2612-DEV-926: open for registration with no product yet; the first
      // registration makes the free one (register_free_admission).
      : products.length === 0 && event.allow_guest_registration === true ? 'free'
      // Passes already sold stay valid after sales stop.
      : paid.length > 0 ? 'code'
      : 'closed',
    selling,
  }
}

/** Online entries can be used from the start of the event's Sofia day until it ends. */
export function onlineWindow(event: { start_time: string; end_time: string }, now = Date.now()): 'before' | 'open' | 'over' {
  if (now >= Date.parse(event.end_time)) return 'over'
  return now < Date.parse(windowOpens(event.start_time)) ? 'before' : 'open'
}

export function windowOpens(startTime: string): string {
  return fromSofiaLocalInput(`${toSofiaLocalInput(startTime).slice(0, 10)}T00:00`)
}
