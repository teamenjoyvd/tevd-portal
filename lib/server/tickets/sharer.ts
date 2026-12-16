import type { ArrivedVia } from '@/lib/email/templates/ShareGuestAttendedEmail'
import type { createServiceClient } from '@/lib/supabase/service'
import { notifySharerOfAttendance, notifySharerOfRegistration } from '@/lib/notifications/share-events'

// ADR-022 step 1e: the sharer hears about a guest at real stages only:
// registered (free or paid), and in the meeting or through the door.

type Supabase = ReturnType<typeof createServiceClient>
export type Arrival = { share_link_id: string | null; pass_id: string; attendee_name: string }

/** The admission's own link, else the link the order behind its pass came through. */
export async function admissionShareLink(supabase: Supabase, a: Pick<Arrival, 'share_link_id' | 'pass_id'>): Promise<string | null> {
  if (a.share_link_id !== null) return a.share_link_id
  const { data, error } = await supabase
    .from('ticket_passes')
    .select('ticket_orders(share_link_id)')
    .eq('id', a.pass_id)
    .maybeSingle()
  if (error) throw error
  const order = (data as { ticket_orders: { share_link_id: string | null } | null } | null)?.ticket_orders
  return order?.share_link_id ?? null
}

/** Each admission that has just arrived tells its sharer once. Never throws. */
export async function notifyArrived(supabase: Supabase, arrivals: Arrival[], via: ArrivedVia): Promise<void> {
  for (const a of arrivals) {
    try {
      const link = await admissionShareLink(supabase, a)
      if (link !== null) notifySharerOfAttendance(link, a.attendee_name, via)
    } catch (err) {
      console.error('[tickets] sharer arrival notice', err instanceof Error ? err.name : 'error')
    }
  }
}

/** A paid order through a share link tells its sharer, once. Never throws. */
export async function creditOrderShare(supabase: Supabase, orderId: string): Promise<void> {
  try {
    const { data, error } = await supabase.from('ticket_orders').select('share_link_id, buyer_name').eq('id', orderId).maybeSingle()
    if (error) throw error
    if (!data?.share_link_id) return
    // Registrations per link are counted from share_link_id, not click_count (2612-DEV-926).
    notifySharerOfRegistration(data.share_link_id, data.buyer_name)
  } catch (err) {
    console.error('[tickets] sharer order notice', err instanceof Error ? err.name : 'error')
  }
}
