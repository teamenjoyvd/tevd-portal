import type { createServiceClient } from '@/lib/supabase/service'
import { inLang, places, type EventCard, type Lang } from '@/lib/email/messages/types'
import { attendModes, type AttendMode } from '@/lib/server/tickets/flow'

type ServiceClient = ReturnType<typeof createServiceClient>

/** What an email says about an event (ADR-025). */
export type EmailEvent = {
  id: string
  title: string
  start_time: string
  modes: AttendMode[]
  zoom: boolean
  address: string | null
}

export const EMAIL_EVENT_COLUMNS = 'id, title, start_time, source, zoom_event_ref, meeting_url, location, in_person_capacity'

export function toEmailEvent(row: {
  id: string; title: string; start_time: string; source: string; zoom_event_ref: string | null
  meeting_url: string | null; location: string | null; in_person_capacity: number | null
}): EmailEvent {
  const location = (row.location ?? '').trim()
  return {
    id: row.id,
    title: row.title,
    start_time: row.start_time,
    modes: attendModes(row),
    zoom: row.source === 'zoom' || row.zoom_event_ref !== null,
    // A calendar's location can hold a meeting link: never an address, never in an email.
    address: location === '' || /https?:\/\/|zoom\.us/i.test(location) ? null : location,
  }
}

export async function loadEmailEvent(supabase: ServiceClient, eventId: string): Promise<EmailEvent | null> {
  const { data, error } = await supabase.from('calendar_events').select(EMAIL_EVENT_COLUMNS).eq('id', eventId).maybeSingle()
  if (error) throw error
  return data === null ? null : toEmailEvent(data)
}

/** `modes`: how this reader can attend, when that is less than the event offers. */
export function eventCard(lang: Lang, event: EmailEvent, modes: AttendMode[] = event.modes): EventCard {
  const t = inLang(lang)
  const online = event.zoom ? places.zoom(t) : places.online(t)
  const place = !modes.includes('in_person') ? online
    : modes.includes('online') ? [places.either(t), event.address].filter((x) => x !== null).join(': ')
    : event.address ?? places.inPerson(t)
  return { title: event.title, start: event.start_time, place }
}
