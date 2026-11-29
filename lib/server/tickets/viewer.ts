import type { createServiceClient } from '@/lib/supabase/service'

type ServiceClient = ReturnType<typeof createServiceClient>

/**
 * 2611-DEV-855 — what the event popup needs to know about tickets for one
 * viewer. Never carries a code, QR token or join link: the popup only links to
 * the pages that hand those out.
 */
export type ViewerTicket = {
  kind: 'free' | 'code' | 'closed'
  selling: boolean
  /** Cheapest active single, else cheapest active paid product; null when nothing is sold. */
  price_cents: number | null
  /** The viewer already holds an active admission for this event. */
  admitted: boolean
  /** Entries left on the viewer's own active, unexpired passes valid for this event. */
  pass_entries_left: number
}

type Product = { id: string; kind: string; active: boolean; price_cents: number; event_id: string | null; series_key: string | null }
type Pass = {
  id: string
  product_id: string
  status: string
  expires_at: string
  entries_total: number
  admissions: { event_id: string; status: string }[]
}
type EventKey = { id: string; series_key: string | null; ended: boolean; cancelled: boolean }

const LIVE = new Set(['pending_zoom', 'active'])

/** Pure: the decision, from rows already loaded. */
export function describeViewerTicket(event: EventKey, products: Product[], passes: Pass[], now: number): ViewerTicket {
  const mine = products.filter((p) => p.event_id === event.id || (p.series_key !== null && p.series_key === event.series_key))
  const paid = mine.filter((p) => p.kind !== 'free_registration')
  const activePaid = paid.filter((p) => p.active).sort((a, b) => a.price_cents - b.price_cents)
  const free = mine.some((p) => p.kind === 'free_registration' && p.active)
  const forEvent = new Set(mine.map((p) => p.id))

  let admitted = false
  let left = 0
  for (const pass of passes) {
    if (!forEvent.has(pass.product_id) || pass.status !== 'active') continue
    const live = pass.admissions.filter((a) => LIVE.has(a.status))
    if (live.some((a) => a.event_id === event.id)) admitted = true
    if (Date.parse(pass.expires_at) > now) left += Math.max(0, pass.entries_total - live.length)
  }

  const single = activePaid.find((p) => p.kind === 'single')
  return {
    kind: free ? 'free' : paid.length > 0 ? 'code' : 'closed',
    selling: activePaid.length > 0 && !event.ended && !event.cancelled,
    price_cents: (single ?? activePaid[0])?.price_cents ?? null,
    admitted,
    pass_entries_left: left,
  }
}

/** Loads the rows for describeViewerTicket. `profileId` null: an anonymous viewer, no passes. */
export async function getViewerTicket(
  supabase: ServiceClient,
  event: { id: string; series_key: string | null; end_time: string; cancelled_at: string | null; tickets_cancelled_at: string | null },
  profileId: string | null,
  now = Date.now(),
): Promise<ViewerTicket> {
  const productFilter = event.series_key === null ? `event_id.eq.${event.id}` : `event_id.eq.${event.id},series_key.eq.${event.series_key}`
  const { data: products, error } = await supabase
    .from('ticket_products')
    .select('id, kind, active, price_cents, event_id, series_key')
    .or(productFilter)
  if (error) throw error

  let passes: Pass[] = []
  if (profileId !== null && products.length > 0) {
    const { data, error: passError } = await supabase
      .from('ticket_passes')
      .select('id, product_id, status, expires_at, entries_total, admissions:ticket_admissions(event_id, status)')
      .eq('holder_profile_id', profileId)
      .in('product_id', products.map((p) => p.id))
    if (passError) throw passError
    passes = data
  }

  return describeViewerTicket(
    {
      id: event.id,
      series_key: event.series_key,
      // Sales end 30 minutes after the end, as getSale decides.
      ended: now >= Date.parse(event.end_time) + 30 * 60_000,
      cancelled: event.cancelled_at !== null || event.tickets_cancelled_at !== null,
    },
    products,
    passes,
    now,
  )
}
