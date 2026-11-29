import type { createServiceClient } from '@/lib/supabase/service'
import { SALES_GRACE_MS } from './sales'

type ServiceClient = ReturnType<typeof createServiceClient>

/**
 * 2611-DEV-860, ADR-020: the price exceptions an admin sets on one event. Most
 * events keep the €5 they got when linked. This changes the event's own
 * products only. A series price covers every session, so it is shown here and
 * not edited per event.
 */
export type EventPrice = {
  editable: boolean
  /** Why not editable. */
  reason: 'series' | 'ended' | 'not_ticketed' | null
  /** What the event's own products say today. */
  state: { kind: 'paid'; price_cents: number } | { kind: 'free' } | { kind: 'none' }
  /** For a series event: the cheapest active single or pack of the series. */
  series_price_cents: number | null
}

export type PriceChange = { kind: 'paid'; price_cents: number } | { kind: 'free' }

type Product = { id: string; kind: string; active: boolean; price_cents: number; event_id: string | null; series_key: string | null }
type EventRow = { id: string; source: string; series_key: string | null; end_time: string }

export const MAX_PRICE_CENTS = 100_000

export function describePrice(event: EventRow, products: Product[], now: number): EventPrice {
  const own = products.filter((p) => p.event_id === event.id)
  const series = products.filter((p) => event.series_key !== null && p.series_key === event.series_key)
  const single = own.find((p) => p.kind === 'single' && p.active)
  const free = own.find((p) => p.kind === 'free_registration' && p.active)
  const seriesPaid = series.filter((p) => p.active && p.kind !== 'free_registration').sort((a, b) => a.price_cents - b.price_cents)

  const reason: EventPrice['reason'] =
    event.series_key !== null ? 'series'
    : event.source !== 'zoom' && own.length === 0 ? 'not_ticketed'
    : now >= Date.parse(event.end_time) + SALES_GRACE_MS ? 'ended'
    : null
  return {
    editable: reason === null,
    reason,
    state: free ? { kind: 'free' } : single ? { kind: 'paid', price_cents: single.price_cents } : { kind: 'none' },
    series_price_cents: seriesPaid[0]?.price_cents ?? null,
  }
}

export type PriceOp =
  | { op: 'update'; id: string; patch: { price_cents?: number; active: boolean } }
  | { op: 'insert'; row: { kind: 'single' | 'free_registration'; event_id: string; price_cents: number; entries: 1 } }

/**
 * Pure. Never deletes a product: one that has sold keeps its passes valid, so
 * it is switched off instead. Only the event's own products are touched.
 */
export function planPriceChange(eventId: string, products: Product[], change: PriceChange): PriceOp[] {
  const own = products.filter((p) => p.event_id === eventId)
  const single = own.find((p) => p.kind === 'single')
  const free = own.find((p) => p.kind === 'free_registration')
  const ops: PriceOp[] = []

  if (change.kind === 'paid') {
    if (single === undefined) {
      ops.push({ op: 'insert', row: { kind: 'single', event_id: eventId, price_cents: change.price_cents, entries: 1 } })
    } else if (!single.active || single.price_cents !== change.price_cents) {
      ops.push({ op: 'update', id: single.id, patch: { price_cents: change.price_cents, active: true } })
    }
    if (free?.active) ops.push({ op: 'update', id: free.id, patch: { active: false } })
  } else {
    for (const p of own) {
      if (p.kind !== 'free_registration' && p.active) ops.push({ op: 'update', id: p.id, patch: { active: false } })
    }
    if (free === undefined) {
      ops.push({ op: 'insert', row: { kind: 'free_registration', event_id: eventId, price_cents: 0, entries: 1 } })
    } else if (!free.active) {
      ops.push({ op: 'update', id: free.id, patch: { active: true } })
    }
  }
  return ops
}

async function load(supabase: ServiceClient, eventId: string) {
  const { data: event, error } = await supabase
    .from('calendar_events')
    .select('id, source, series_key, end_time')
    .eq('id', eventId)
    .maybeSingle()
  if (error) throw error
  if (event === null) return null
  const filter = event.series_key === null ? `event_id.eq.${event.id}` : `event_id.eq.${event.id},series_key.eq.${event.series_key}`
  const { data: products, error: productsError } = await supabase
    .from('ticket_products')
    .select('id, kind, active, price_cents, event_id, series_key')
    .or(filter)
  if (productsError) throw productsError
  return { event, products }
}

export async function getEventPrice(supabase: ServiceClient, eventId: string, now = Date.now()): Promise<EventPrice | null> {
  const loaded = await load(supabase, eventId)
  return loaded === null ? null : describePrice(loaded.event, loaded.products, now)
}

export type SetPriceResult = { ok: true; price: EventPrice } | { ok: false; code: 'not_found' | NonNullable<EventPrice['reason']> }

/** Applies the change and writes one ticket_audit row with before and after. */
export async function setEventPrice(
  supabase: ServiceClient,
  eventId: string,
  change: PriceChange,
  actorProfileId: string,
  now = Date.now(),
): Promise<SetPriceResult> {
  const loaded = await load(supabase, eventId)
  if (loaded === null) return { ok: false, code: 'not_found' }
  const before = describePrice(loaded.event, loaded.products, now)
  if (before.reason !== null) return { ok: false, code: before.reason }

  const ops = planPriceChange(eventId, loaded.products, change)
  for (const op of ops) {
    const { error } =
      op.op === 'update'
        ? await supabase.from('ticket_products').update(op.patch).eq('id', op.id)
        : await supabase.from('ticket_products').insert(op.row)
    if (error) throw error
  }

  const after = await getEventPrice(supabase, eventId, now)
  if (after === null) return { ok: false, code: 'not_found' }
  if (ops.length > 0) {
    const { error } = await supabase.from('ticket_audit').insert({
      actor_profile_id: actorProfileId,
      action: 'event_price_changed',
      before: { event_id: eventId, ...before.state },
      after: { event_id: eventId, ...after.state },
    })
    if (error) throw error
  }
  return { ok: true, price: after }
}
