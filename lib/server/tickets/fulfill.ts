import type Stripe from 'stripe'
import type { createServiceClient } from '@/lib/supabase/service'
import { ticketErrorCode } from './errors'
import { withFreshCodeList, type TicketPass } from './passes'
import { creditOrderShare, notifyArrived } from './sharer'

type Deps = {
  supabase: ReturnType<typeof createServiceClient>
  stripe: Pick<Stripe, 'checkout'>
  /** `eventId`: the session it was bought for, which the email links to. */
  sendEmail: (passId: string, eventId: string | null) => Promise<unknown>
}

type FulfilData = {
  just_fulfilled: boolean
  pass: TicketPass
  passes: TicketPass[]
  door_admission_id: string | null
  door_error: string | null
}

export type FulfilResult =
  | { status: 'not_found' | 'unpaid' | 'mismatch' }
  | {
      status: 'fulfilled'
      /** The buyer's own pass (order_seq 1). */
      pass: TicketPass
      /** 2611-DEV-862: every pass of the order, the buyer's first. */
      passes: TicketPass[]
      eventId: string | null
      justFulfilled: boolean
      doorAdmitted: boolean
      doorError: string | null
    }

/** Safe to call any number of times, from the webhook and the return page at once. */
export async function fulfillOrder({ supabase, stripe, sendEmail }: Deps, sessionId: string): Promise<FulfilResult> {
  const session = await stripe.checkout.sessions.retrieve(sessionId)
  if (session.client_reference_id === null) return { status: 'not_found' }
  const { data: order, error } = await supabase
    .from('ticket_orders')
    .select('id, quantity, total_cents, currency, stripe_checkout_session_id')
    .eq('id', session.client_reference_id)
    .maybeSingle()
  if (error) throw error
  if (order === null || order.stripe_checkout_session_id !== session.id) return { status: 'not_found' }
  if (session.payment_status !== 'paid') return { status: 'unpaid' }
  if (session.amount_total !== order.total_cents || session.currency !== 'eur' || order.currency !== 'eur') {
    console.error('[tickets] payment does not match the order', order.id)
    return { status: 'mismatch' }
  }

  const result = await withFreshCodeList(order.quantity, (codes) =>
    supabase.rpc('fulfill_ticket_order_v2', { p_order_id: order.id, p_session_id: session.id, p_codes: codes }),
  )
  if (result.error) {
    if (ticketErrorCode(result.error) === 'not_found') return { status: 'not_found' }
    throw result.error
  }
  const data = result.data as unknown as FulfilData

  // Each person gets their own pass by email. The claim inside decides whether
  // anything is sent; a failure is retried by the email job and must not hide
  // the pass from the buyer.
  for (const pass of data.passes) {
    try {
      await sendEmail(pass.id, session.metadata?.event_id ?? null)
    } catch (err) {
      console.error('[tickets] pass email failed', pass.id, err instanceof Error ? err.name : 'error')
    }
  }
  // ADR-022: the first fulfilment is the registration; a door purchase is also the arrival.
  if (data.just_fulfilled) {
    await creditOrderShare(supabase, order.id)
    if (data.door_admission_id !== null) await notifyDoorArrival(supabase, data.door_admission_id)
  }
  return {
    status: 'fulfilled',
    pass: data.pass,
    passes: data.passes,
    eventId: session.metadata?.event_id ?? null,
    justFulfilled: data.just_fulfilled,
    doorAdmitted: data.door_admission_id !== null,
    doorError: data.door_error,
  }
}

/** A door purchase admits the buyer tonight: that is their arrival. Never throws. */
async function notifyDoorArrival(supabase: Deps['supabase'], admissionId: string) {
  const { data, error } = await supabase.from('ticket_admissions').select('share_link_id, pass_id, attendee_name').eq('id', admissionId).maybeSingle()
  if (error) console.error('[tickets] door arrival notice', error.code ?? 'error')
  else if (data !== null) await notifyArrived(supabase, [data], 'door')
}
