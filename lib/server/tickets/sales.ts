import type { createServiceClient } from '@/lib/supabase/service'
import type { Database } from '@/types/supabase'
import { attendModes, type AttendMode } from './flow'

type ServiceClient = ReturnType<typeof createServiceClient>
export type TicketProductRow = Database['public']['Tables']['ticket_products']['Row']

const EVENT_COLUMNS = 'id, title, start_time, end_time, source, series_key, in_person_capacity, tickets_cancelled_at, cancelled_at, zoom_event_ref, meeting_url, location' as const
/** Sales end 30 minutes after the official end. */
export const SALES_GRACE_MS = 30 * 60_000

export type SaleEvent = Pick<
  Database['public']['Tables']['calendar_events']['Row'],
  | 'id' | 'title' | 'start_time' | 'end_time' | 'source' | 'series_key' | 'in_person_capacity' | 'tickets_cancelled_at' | 'cancelled_at'
  | 'zoom_event_ref' | 'meeting_url' | 'location'
>
export type Sale = { event: SaleEvent; products: TicketProductRow[]; salesOpen: boolean; onlineOver: boolean }

/**
 * The event and what is sold for it, or null when it is not a ticketed event.
 * `source` alone does not make an event ticketed: ordinary admin-created events
 * are 'portal' too, so a portal event also needs a product.
 */
export async function getSale(supabase: ServiceClient, eventId: string, now = Date.now()): Promise<Sale | null> {
  const { data: event, error } = await supabase.from('calendar_events').select(EVENT_COLUMNS).eq('id', eventId).maybeSingle()
  if (error) throw error
  if (event === null || (event.source !== 'zoom' && event.source !== 'portal')) return null

  const { data: rows, error: productsError } = await supabase
    .from('ticket_products')
    .select('*')
    .eq('active', true)
    .in('kind', ['single', 'pack'])
    .order('price_cents')
  if (productsError) throw productsError
  const products = rows.filter(
    (p) => p.event_id === event.id || (p.series_key !== null && p.series_key === event.series_key),
  )
  if (event.source !== 'zoom' && products.length === 0) return null

  const end = Date.parse(event.end_time)
  return {
    event,
    products,
    salesOpen: products.length > 0 && event.tickets_cancelled_at === null && !event.cancelled_at && now < end + SALES_GRACE_MS,
    onlineOver: now >= end,
  }
}

const sofiaDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' })

/** A door purchase uses one entry tonight, so the event must be on the same Sofia day. */
export function isDoorOpen(event: SaleEvent, now = Date.now()): boolean {
  return sofiaDay.format(now) === sofiaDay.format(new Date(event.start_time))
}

/** 2612-DEV-1078: places left per mode, held places included. null: no limit. */
export type PlacesLeft = Record<AttendMode, number | null>

export async function placesLeft(supabase: ServiceClient, eventId: string): Promise<PlacesLeft> {
  const { data, error } = await supabase.rpc('event_places_left', { p_event_id: eventId })
  if (error) throw error
  const left = (data ?? {}) as { online?: number | null; in_person?: number | null }
  return { online: left.online ?? null, in_person: left.in_person ?? null }
}

/**
 * 2612-DEV-1078: what a single ticket can be bought for. A single is for this
 * evening, online or in the room: a mode the event offers, with a place left,
 * and online only until the event ends. The database checks again when paying starts.
 */
export function singleModes(sale: Pick<Sale, 'event' | 'onlineOver'>, left: PlacesLeft): { open: AttendMode[]; full: AttendMode[] } {
  const offered = attendModes(sale.event).filter((m) => m !== 'online' || !sale.onlineOver)
  const isFull = (m: AttendMode) => left[m] !== null && left[m] <= 0
  return { open: offered.filter((m) => !isFull(m)), full: offered.filter(isFull) }
}
