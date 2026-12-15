import type Stripe from 'stripe'
import type { createServiceClient } from '@/lib/supabase/service'
import { AdminActionError, revokeAdmission } from './admin'
import { alertAdmins } from './alerts'
import { fulfillOrder } from './fulfill'
import type { ZoomPort } from './zoom-port'
import { formatCurrency } from '@/lib/format'

type Deps = {
  supabase: ReturnType<typeof createServiceClient>
  stripe: Stripe
  zoom: ZoomPort
  sendEmail: (passId: string, eventId: string | null) => Promise<unknown>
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

/**
 * Voids every pass of the order (2611-DEV-862: a bulk order has several) and
 * ends their places (2612-DEV-1053). A redelivery after a partial failure finds
 * the passes void already and still ends the places that are left.
 */
async function voidOrder(deps: Deps, orderId: string, reason: 'refunded' | 'disputed'): Promise<void> {
  const { supabase } = deps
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
  if (live.length > 0) {
    const { error: voidError } = await supabase
      .from('ticket_passes')
      .update({ status: 'void', void_reason: reason })
      .in('id', live.map((p) => p.id))
    if (voidError) throw voidError
    const { error: auditError } = await supabase
      .from('ticket_audit')
      .insert(live.map((p) => ({ action: 'stripe_void', pass_id: p.id, after: { reason } })))
    if (auditError) console.error('[tickets] audit failed', orderId)
  }

  const places = await endPlaces(deps, passes.map((p) => p.id))
  if (live.length === 0 && places.ended === 0 && places.notInZoom === 0) return
  await alertAdmins(
    supabase,
    [
      `A ticket payment was ${reason}.`,
      passes.length === 1 ? 'Its pass is void.' : `Its ${passes.length} passes are void.`,
      ...(places.ended > 0 ? [`Places ended: ${places.ended}.`] : []),
      ...(places.notInZoom > 0 ? [`Still registered in Zoom: ${places.notInZoom}. Retry under Admin, Tickets.`] : []),
      ...(places.attended > 0 ? [`Already in the meeting or the room: ${places.attended}. Remove them by hand.`] : []),
    ].join(' '),
  )
}

/**
 * Ends the places of these passes on events that are not over: the seat and the
 * email are free again and Zoom forgets the registrant. Someone who already
 * attended keeps the place, which attendance and reports read. When Zoom
 * refuses, the place is ended all the same and stays in the admin's "still
 * registered in Zoom" list.
 */
async function endPlaces({ supabase, zoom }: Deps, passIds: string[]) {
  const { data: rows, error } = await supabase
    .from('ticket_admissions')
    .select('id, attended_online_at, checked_in_at, calendar_events!inner(end_time)')
    .in('pass_id', passIds)
    .in('status', ['pending_zoom', 'active', 'waitlisted'])
    .gt('calendar_events.end_time', new Date().toISOString())
  if (error) throw error
  const open = rows.filter((r) => r.attended_online_at === null && r.checked_in_at === null)
  const out = { ended: 0, notInZoom: 0, attended: rows.length - open.length }
  for (const row of open) {
    try {
      const { zoomCancelled } = await revokeAdmission({ supabase, zoom, adminId: null }, row.id)
      out.ended++
      if (!zoomCancelled) out.notInZoom++
    } catch (err) {
      // Ended meanwhile, by the attendee or an admin. Anything else: Stripe redelivers.
      if (!(err instanceof AdminActionError)) throw err
    }
  }
  return out
}
