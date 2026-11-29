import type { createServiceClient } from '@/lib/supabase/service'

type ServiceClient = ReturnType<typeof createServiceClient>

export type SeriesOption = { key: string; label: string }

/**
 * Every series key with a product or a linked event. The label is the newest
 * linked event's title: the series is named in Zoom, not in code (2611-DEV-859).
 * Shared by the Zoom link form and the tickets admin (2611-DEV-869).
 */
export async function seriesOptions(supabase: ServiceClient): Promise<SeriesOption[]> {
  const [products, events] = await Promise.all([
    supabase.from('ticket_products').select('series_key').not('series_key', 'is', null),
    supabase
      .from('calendar_events')
      .select('series_key, title')
      .not('series_key', 'is', null)
      .order('start_time', { ascending: false }),
  ])
  if (products.error) throw products.error
  if (events.error) throw events.error
  const labels = new Map<string, string>()
  for (const e of events.data) if (e.series_key !== null && !labels.has(e.series_key)) labels.set(e.series_key, e.title)
  const keys = new Set([...products.data.flatMap((p) => (p.series_key === null ? [] : [p.series_key])), ...labels.keys()])
  return [...keys].sort().map((key) => ({ key, label: labels.get(key) ?? key }))
}
