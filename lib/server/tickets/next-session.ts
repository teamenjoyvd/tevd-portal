import type { createServiceClient } from '@/lib/supabase/service'
import type { TicketPass } from './passes'

type ServiceClient = ReturnType<typeof createServiceClient>
export type Session = { id: string; start_time: string }

/** The series' session that is on now or comes next, skipping cancelled ones. `before`: it must start by then. */
export async function nextSession(supabase: ServiceClient, seriesKey: string, before?: string): Promise<Session | null> {
  const { data, error } = await supabase
    .from('calendar_events')
    .select('id, start_time')
    .eq('series_key', seriesKey)
    .is('cancelled_at', null)
    .is('tickets_cancelled_at', null)
    .gt('end_time', new Date().toISOString())
    .order('start_time')
    .limit(1)
    .maybeSingle()
  if (error) throw error
  return data === null || (before !== undefined && Date.parse(data.start_time) >= Date.parse(before)) ? null : data
}

/** 2612-DEV-1078: the series' first session starting after `after`, skipping cancelled ones. */
export async function followingSession(supabase: ServiceClient, seriesKey: string, after: string): Promise<Session | null> {
  const { data, error } = await supabase
    .from('calendar_events')
    .select('id, start_time')
    .eq('series_key', seriesKey)
    .is('cancelled_at', null)
    .is('tickets_cancelled_at', null)
    .gt('start_time', after)
    .order('start_time')
    .limit(1)
    .maybeSingle()
  if (error) throw error
  return data
}

/**
 * 2612-DEV-1055: the session whose join page a ticket's email links to. The one
 * it was bought for while that is still ahead, else the next one it covers.
 * null: nothing left to join, or a free place, which has its own link.
 */
export async function sessionForPass(
  supabase: ServiceClient,
  pass: Pick<TicketPass, 'product_id' | 'expires_at'>,
  boughtFor?: string | null,
): Promise<Session | null> {
  const { data: product, error } = await supabase
    .from('ticket_products')
    .select('kind, event_id, series_key')
    .eq('id', pass.product_id)
    .maybeSingle()
  if (error) throw error
  if (product === null || product.kind === 'free_registration') return null

  const eventId = boughtFor ?? product.event_id
  if (eventId !== null) {
    const { data: event, error: eventError } = await supabase
      .from('calendar_events')
      .select('id, start_time')
      .eq('id', eventId)
      .is('cancelled_at', null)
      .is('tickets_cancelled_at', null)
      .gt('end_time', new Date().toISOString())
      .maybeSingle()
    if (eventError) throw eventError
    if (event !== null) return event
  }
  return product.series_key === null ? null : nextSession(supabase, product.series_key, pass.expires_at)
}
