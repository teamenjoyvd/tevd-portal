import type Stripe from 'stripe'
import type { createServiceClient } from '@/lib/supabase/service'
import { alertAdmins } from './alerts'
import { fulfillOrder } from './fulfill'
import { formatCurrency } from '@/lib/format'

type Deps = {
  supabase: ReturnType<typeof createServiceClient>
  stripe: Stripe
  sendEmail: (passId: string) => Promise<unknown>
}

const idOf = (value: string | { id: string }) => (typeof value === 'string' ? value : value.id)

/** Throws to make Stripe redeliver; the event is marked processed only when this returns. */
export async function handleStripeEvent(deps: Deps, event: Stripe.Event): Promise<void> {
  const { supabase } = deps
  const { data: seen, error } = await supabase
    .from('stripe_events')
    .select('processed_at')
    .eq('event_id', event.id)
    .maybeSingle()
  if (error) throw error
  if (seen?.processed_at) return

  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded': {
      const result = await fulfillOrder(deps, event.data.object.id)
      if (result.status === 'mismatch') {
        await alertAdmins(supabase, 'A ticket payment does not match its order. No pass was issued. Check it in Stripe.')
      }
      if (result.status === 'fulfilled' && result.justFulfilled && result.doorError !== null) {
        await alertAdmins(supabase, 'A ticket was bought at the door but the person could not be admitted. The entry is unused.')
      }
      break
    }
    case 'checkout.session.expired': {
      const { error: expireError } = await supabase
        .from('ticket_orders')
        .update({ status: 'expired' })
        .eq('stripe_checkout_session_id', event.data.object.id)
        .eq('status', 'pending')
      if (expireError) throw expireError
      break
    }
    case 'charge.refunded': {
      const charge = event.data.object
      const orderId = charge.metadata.order_id
      if (!orderId) break
      await recordRefund(supabase, orderId, charge.amount_refunded ?? 0)
      if (charge.refunded) await voidOrder(deps, orderId, 'refunded')
      else {
        const amount = formatCurrency((charge.amount_refunded ?? 0) / 100, (charge.currency ?? 'eur').toUpperCase())
        await alertAdmins(supabase, `A ticket payment was partly refunded (${amount} so far). Its passes are still valid.`)
      }
      break
    }
    case 'charge.dispute.created': {
      const charge = await deps.stripe.charges.retrieve(idOf(event.data.object.charge))
      if (charge.metadata.order_id) await voidOrder(deps, charge.metadata.order_id, 'disputed')
      break
    }
    default:
      return
  }

  const { error: markError } = await supabase
    .from('stripe_events')
    .upsert({ event_id: event.id, type: event.type, processed_at: new Date().toISOString() })
  if (markError) throw markError
}

/**
 * 2612-DEV-930: how much went back, on the order. Stripe's amount_refunded is
 * cumulative, so a late or replayed event carries a smaller or equal number
 * and is ignored; the amount only grows. An order that is not ours matches
 * nothing.
 */
async function recordRefund(supabase: Deps['supabase'], orderId: string, amountRefunded: number): Promise<void> {
  if (!(amountRefunded > 0)) return
  const { error } = await supabase
    .from('ticket_orders')
    .update({ refunded_cents: amountRefunded, refunded_at: new Date().toISOString() })
    .eq('id', orderId)
    .lt('refunded_cents', amountRefunded)
  if (error) throw error
}

/** Voids every pass of the order (2611-DEV-862: a bulk order has several). */
async function voidOrder({ supabase }: Deps, orderId: string, reason: 'refunded' | 'disputed'): Promise<void> {
  const { data: passes, error } = await supabase.from('ticket_passes').select('id, status').eq('order_id', orderId)
  if (error) throw error
  if (passes.length === 0) {
    const { data: order, error: orderError } = await supabase.from('ticket_orders').select('id').eq('id', orderId).maybeSingle()
    if (orderError) throw orderError
    // Not one of ours (the Stripe account may serve other things).
    if (order === null) return
    // Stripe does not order events: retry until the pass exists, then void it.
    throw new Error('Pass not issued yet')
  }
  const live = passes.filter((p) => p.status !== 'void')
  if (live.length === 0) return
  const { error: voidError } = await supabase
    .from('ticket_passes')
    .update({ status: 'void', void_reason: reason })
    .in('id', live.map((p) => p.id))
  if (voidError) throw voidError
  const { error: auditError } = await supabase
    .from('ticket_audit')
    .insert(live.map((p) => ({ action: 'stripe_void', pass_id: p.id, after: { reason } })))
  if (auditError) console.error('[tickets] audit failed', orderId)
  await alertAdmins(
    supabase,
    live.length === 1
      ? `A ticket payment was ${reason}. Its pass is void. Anyone already let in online must be removed in Zoom by hand.`
      : `A ticket payment was ${reason}. Its ${live.length} passes are void. Anyone already let in online must be removed in Zoom by hand.`,
  )
}
