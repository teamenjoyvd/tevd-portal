import type { createServiceClient } from '@/lib/supabase/service'
import { MAX_ATTEMPTS } from '@/lib/server/event-cancellations'

type ServiceClient = ReturnType<typeof createServiceClient>

/** A cancelled event whose finalisation is not done in time (2611-DEV-829). */
export type FailedItem = { id: string; title: string; start_time: string; cancelled_at: string; errors: string[] }
/** Restored after its notices went out; ticket consequences stand. */
export type RestoredItem = { id: string; title: string; start_time: string; cancel_finalised_at: string }
/** A paid ticket for this one event, which was cancelled: refunded by hand in Stripe. */
export type RefundItem = {
  pass_id: string
  event_id: string
  event_title: string
  holder_name: string
  holder_email: string
  total_cents: number
  currency: string
  stripe_url: string
}
export type EventAttention = { failed: FailedItem[]; restored: RestoredItem[]; refunds: RefundItem[] }

/**
 * Longer than the Google grace (30 min) plus a job lease (10 min) and a run
 * (5 min): an event still unfinalised after this needs a person.
 */
export const OVERDUE_MS = 60 * 60_000

/** The admin calendar's Needs attention list. Each item leaves once resolved. */
export async function listEventAttention(supabase: ServiceClient, now = new Date()): Promise<EventAttention> {
  const [failed, restored, refunds] = await Promise.all([
    failedFinalisations(supabase, now),
    restoredAfterFinalisation(supabase),
    refundsOwed(supabase),
  ])
  return { failed, restored, refunds }
}

async function failedFinalisations(supabase: ServiceClient, now: Date): Promise<FailedItem[]> {
  const { data: pending, error } = await supabase
    .from('calendar_events')
    .select('id, title, start_time, cancelled_at')
    .not('cancelled_at', 'is', null)
    .is('cancel_finalised_at', null)
    .order('cancelled_at')
  if (error) throw error
  if (!pending || pending.length === 0) return []

  const { data: notices, error: noticeError } = await supabase
    .from('event_cancel_notices')
    .select('event_id, recipient, attempts, last_error')
    .in('event_id', pending.map((e) => e.id))
    .is('sent_at', null)
  if (noticeError) throw noticeError

  const out: FailedItem[] = []
  for (const event of pending) {
    if (event.cancelled_at === null) continue
    const unsent = (notices ?? []).filter((n) => n.event_id === event.id)
    const gaveUp = unsent.some((n) => n.attempts >= MAX_ATTEMPTS)
    const overdue = now.getTime() - Date.parse(event.cancelled_at) > OVERDUE_MS
    if (!gaveUp && !overdue) continue
    out.push({
      id: event.id,
      title: event.title,
      start_time: event.start_time,
      cancelled_at: event.cancelled_at,
      // Who the job could not reach, and why. An overdue event with none failed outright before any notice.
      errors: unsent.map((n) => `${n.recipient.replace(/^(email|profile):/, '')}: ${n.last_error ?? 'not sent'}`),
    })
  }
  return out
}

async function restoredAfterFinalisation(supabase: ServiceClient): Promise<RestoredItem[]> {
  const { data, error } = await supabase
    .from('calendar_events')
    .select('id, title, start_time, cancel_finalised_at')
    .is('cancelled_at', null)
    .not('cancel_finalised_at', 'is', null)
    .order('start_time')
  if (error) throw error
  return (data ?? []).flatMap((e) => (e.cancel_finalised_at === null ? [] : [{ ...e, cancel_finalised_at: e.cancel_finalised_at }]))
}

/**
 * The epic's open question (#821): a paid ticket bound to one event has nothing
 * to extend. Until the owner decides, each such active pass on a cancelled
 * event is listed so it can be refunded in Stripe; `charge.refunded` voids the
 * pass, which takes it off the list.
 */
async function refundsOwed(supabase: ServiceClient): Promise<RefundItem[]> {
  const { data: events, error } = await supabase
    .from('calendar_events')
    .select('id, title')
    .not('cancelled_at', 'is', null)
  if (error) throw error
  if (!events || events.length === 0) return []

  const { data: products, error: productError } = await supabase
    .from('ticket_products')
    .select('id, event_id')
    .in('event_id', events.map((e) => e.id))
    .is('validity_days', null)
    .gt('price_cents', 0)
  if (productError) throw productError
  if (!products || products.length === 0) return []

  const { data: passes, error: passError } = await supabase
    .from('ticket_passes')
    .select('id, product_id, holder_name, holder_email, ticket_orders(total_cents, currency, stripe_checkout_session_id)')
    .in('product_id', products.map((p) => p.id))
    .eq('status', 'active')
    .not('order_id', 'is', null)
  if (passError) throw passError

  const eventOf = new Map(products.map((p) => [p.id, p.event_id]))
  const titleOf = new Map(events.map((e) => [e.id, e.title]))
  return (passes ?? []).flatMap((pass) => {
    const eventId = eventOf.get(pass.product_id)
    const order = pass.ticket_orders
    if (!eventId || !order) return []
    return [{
      pass_id: pass.id,
      event_id: eventId,
      event_title: titleOf.get(eventId) ?? '',
      holder_name: pass.holder_name,
      holder_email: pass.holder_email,
      total_cents: order.total_cents,
      currency: order.currency,
      stripe_url: `https://dashboard.stripe.com/search?query=${encodeURIComponent(order.stripe_checkout_session_id ?? pass.holder_email)}`,
    }]
  })
}

/** Run the finalisation again at the next job run, with a fresh three tries per address. */
export async function retryFinalisation(supabase: ServiceClient, id: string): Promise<boolean> {
  const { data, error } = await supabase
    .from('calendar_events')
    .update({ cancel_finalise_at: new Date().toISOString() })
    .eq('id', id)
    .not('cancelled_at', 'is', null)
    .is('cancel_finalised_at', null)
    .select('id')
    .maybeSingle()
  if (error) throw error
  if (data === null) return false
  const { error: resetError } = await supabase
    .from('event_cancel_notices')
    .update({ attempts: 0 })
    .eq('event_id', id)
    .is('sent_at', null)
  if (resetError) throw resetError
  return true
}

/** The admin has dealt with a restore that came after the notices. */
export async function markRestoredHandled(supabase: ServiceClient, id: string): Promise<boolean> {
  const { data, error } = await supabase
    .from('calendar_events')
    .update({ cancel_finalised_at: null })
    .eq('id', id)
    .is('cancelled_at', null)
    .not('cancel_finalised_at', 'is', null)
    .select('id')
    .maybeSingle()
  if (error) throw error
  return data !== null
}
