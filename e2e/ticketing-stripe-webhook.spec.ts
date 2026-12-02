import { expect, test, type APIRequestContext } from '@playwright/test'
import Stripe from 'stripe'
import { randomBytes } from 'crypto'
import { TicketRun, requireFakes } from './ticket-fixtures'
import { E2E_STRIPE_WEBHOOK_SECRET } from './fakes/config.mjs'

/**
 * 2612-DEV-986: what Stripe's webhook does to orders and passes, through the
 * real route and its signature check. These events never call Stripe back:
 * expiry, partial and full refunds, replays.
 * `checkout.session.completed` re-reads the session from Stripe's API, which
 * the fakes do not serve. Its fulfilment runs here through the same database
 * function (fulfill_ticket_order_v2) and is unit-tested in stripe.test.ts.
 */
const run = new TicketRun()
const stripe = new Stripe('sk_test_e2e')
const eventIds: string[] = []

test.beforeAll(async ({ request }) => requireFakes(request))
test.afterAll(async () => {
  if (eventIds.length > 0) await run.sb.from('stripe_events').delete().in('event_id', eventIds)
  await run.cleanup()
})

function stripeEvent(type: string, object: Record<string, unknown>) {
  const id = `evt_e2e_${run.id}_${eventIds.length}`
  eventIds.push(id)
  return { id, object: 'event', type, created: Math.floor(Date.now() / 1000), data: { object }, livemode: false, api_version: '2026-11-18.endive' }
}

async function deliver(request: APIRequestContext, event: unknown, secret = E2E_STRIPE_WEBHOOK_SECRET) {
  const payload = JSON.stringify(event)
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret })
  return request.post('/api/webhooks/stripe', { data: payload, headers: { 'stripe-signature': header, 'content-type': 'application/json' } })
}

const refund = (orderId: string, amountRefunded: number, refunded: boolean) =>
  stripeEvent('charge.refunded', {
    id: `ch_e2e_${run.id}`, object: 'charge', currency: 'eur', amount: 500,
    amount_refunded: amountRefunded, refunded, metadata: { order_id: orderId },
  })

/** A €5 order for one person, as checkout leaves it before payment. */
async function pendingOrder(who: string): Promise<{ orderId: string; sessionId: string }> {
  const event = await run.event()
  const productId = await run.product(event.id, 'single')
  const sessionId = `cs_e2e_${run.id}_${who}`
  const { data, error } = await run.sb
    .from('ticket_orders')
    .insert({ product_id: productId, buyer_name: 'Paula Paid', buyer_email: run.email(who), total_cents: 500, quantity: 1, stripe_checkout_session_id: sessionId })
    .select('id')
    .single()
  if (error) throw error
  return { orderId: data.id, sessionId }
}

async function order(orderId: string) {
  const { data, error } = await run.sb.from('ticket_orders').select('status, refunded_cents, refunded_at').eq('id', orderId).single()
  if (error) throw error
  return data
}

async function passes(orderId: string) {
  const { data, error } = await run.sb.from('ticket_passes').select('status, void_reason').eq('order_id', orderId)
  if (error) throw error
  return data
}

test('an unsigned or wrongly signed event is refused and changes nothing', async ({ request }) => {
  const { orderId } = await pendingOrder('unsigned')
  const expired = stripeEvent('checkout.session.expired', { id: `cs_e2e_${run.id}_unsigned`, object: 'checkout.session' })
  const unsigned = await request.post('/api/webhooks/stripe', { data: JSON.stringify(expired) })
  expect(unsigned.status()).toBe(400)
  expect((await deliver(request, expired, 'whsec_wrong')).status()).toBe(400)
  expect((await order(orderId)).status).toBe('pending')
})

test('an abandoned checkout expires its order, and a replay is harmless', async ({ request }) => {
  const { orderId, sessionId } = await pendingOrder('abandoned')
  const expired = stripeEvent('checkout.session.expired', { id: sessionId, object: 'checkout.session' })
  expect((await deliver(request, expired)).status()).toBe(200)
  expect((await order(orderId)).status).toBe('expired')
  expect((await deliver(request, expired)).status()).toBe(200)
  expect((await order(orderId)).status).toBe('expired')
})

test('a partial refund is recorded and keeps the pass; a full refund voids it; a late smaller refund changes nothing', async ({ request }) => {
  const { orderId, sessionId } = await pendingOrder('refunded')
  const codes = [{ unlock_code: randomBytes(4).toString('hex').toUpperCase(), qr_token: randomBytes(16).toString('hex') }]
  const { error } = await run.sb.rpc('fulfill_ticket_order_v2', { p_order_id: orderId, p_session_id: sessionId, p_codes: codes })
  expect(error).toBeNull()
  expect((await order(orderId)).status).toBe('paid')
  expect(await passes(orderId)).toEqual([expect.objectContaining({ void_reason: null })])

  expect((await deliver(request, refund(orderId, 200, false))).status()).toBe(200)
  expect(await order(orderId)).toMatchObject({ refunded_cents: 200, refunded_at: expect.any(String) })
  expect((await passes(orderId)).map((p) => p.status)).not.toContain('void')

  expect((await deliver(request, refund(orderId, 500, true))).status()).toBe(200)
  expect((await order(orderId)).refunded_cents).toBe(500)
  expect(await passes(orderId)).toEqual([expect.objectContaining({ status: 'void', void_reason: 'refunded' })])

  // Stripe does not order its events; amount_refunded only grows.
  expect((await deliver(request, refund(orderId, 200, false))).status()).toBe(200)
  expect((await order(orderId)).refunded_cents).toBe(500)
})

test('a refund for a charge that is not a ticket is acknowledged and ignored', async ({ request }) => {
  const res = await deliver(request, refund('00000000-0000-4000-8000-000000000000', 500, true))
  expect(res.status()).toBe(200)
})
