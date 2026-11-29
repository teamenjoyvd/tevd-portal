import type { createServiceClient } from '@/lib/supabase/service'
import { seriesOptions, type SeriesOption } from '@/lib/server/events/series'

type ServiceClient = ReturnType<typeof createServiceClient>

/**
 * [2611-DEV-869] What a complimentary pass can be valid for. The admin picks an
 * upcoming event or a series, not a product: since ADR-020 every linked one-off
 * has its own product, so a product list only grows. The server finds the
 * product. A free event needs no pass, so only paid, active products count.
 */
export const COMP_WINDOW_DAYS = 60

export type CompEvent = { id: string; title: string; start_time: string; end_time: string }
export type CompTargets = {
  events: CompEvent[]
  /** Series with a paid product: what a pass can cover. */
  series: SeriesOption[]
  /** Every series' name by key, for labelling passes already issued. */
  seriesLabels: Record<string, string>
}
export type CompTarget = { eventId: string } | { seriesKey: string }

type Product = { id: string; kind: string; event_id: string | null; series_key: string | null }

async function paidProducts(supabase: ServiceClient): Promise<Product[]> {
  const { data, error } = await supabase
    .from('ticket_products')
    .select('id, kind, event_id, series_key')
    .eq('active', true)
    .neq('kind', 'free_registration')
  if (error) throw error
  return data
}

/** A single before a pack: a comp's entries and expiry are set by hand anyway. */
function pick(products: Product[]): string | null {
  return (products.find((p) => p.kind === 'single') ?? products[0])?.id ?? null
}

export async function loadCompTargets(supabase: ServiceClient, now = new Date()): Promise<CompTargets> {
  const until = new Date(now.getTime() + COMP_WINDOW_DAYS * 86_400_000)
  const [products, events, series] = await Promise.all([
    paidProducts(supabase),
    supabase
      .from('calendar_events')
      .select('id, title, start_time, end_time, series_key')
      .gt('end_time', now.toISOString())
      .lte('start_time', until.toISOString())
      .is('cancelled_at', null)
      .is('tickets_cancelled_at', null)
      .order('start_time')
      .limit(200),
    seriesOptions(supabase),
  ])
  if (events.error) throw events.error
  const eventIds = new Set(products.flatMap((p) => (p.event_id === null ? [] : [p.event_id])))
  const seriesKeys = new Set(products.flatMap((p) => (p.series_key === null ? [] : [p.series_key])))
  return {
    events: events.data
      .filter((e) => eventIds.has(e.id) || (e.series_key !== null && seriesKeys.has(e.series_key)))
      .map(({ id, title, start_time, end_time }) => ({ id, title, start_time, end_time })),
    series: series.filter((s) => seriesKeys.has(s.key)),
    seriesLabels: Object.fromEntries(series.map((s) => [s.key, s.label])),
  }
}

/** The product a pass for `target` is issued on, or null when it has no paid product. */
export async function resolveCompProduct(supabase: ServiceClient, target: CompTarget): Promise<string | null> {
  const products = await paidProducts(supabase)
  if ('seriesKey' in target) return pick(products.filter((p) => p.series_key === target.seriesKey))
  const own = pick(products.filter((p) => p.event_id === target.eventId))
  if (own !== null) return own
  const { data: event, error } = await supabase.from('calendar_events').select('series_key').eq('id', target.eventId).maybeSingle()
  if (error) throw error
  if (event?.series_key == null) return null
  return pick(products.filter((p) => p.series_key === event.series_key))
}
