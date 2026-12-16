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
async function pendingOrder(who: string, fields: Record<string, unknown> = {}) {
  const event = await run.event(fields)
  const productId = await run.product(event.id, 'single')
  const sessionId = `cs_e2e_${run.id}_${who}`
  const { data, error } = await run.sb
    .from('ticket_orders')
    .insert({ product_id: productId, buyer_name: 'Paula Paid', buyer_email: run.email(who), total_cents: 500, quantity: 1, stripe_checkout_session_id: sessionId })
    .select('id')
    .single()
  if (error) throw error
  return { orderId: data.id as string, sessionId, eventId: event.id, session: event.session }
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

// 2612-DEV-1051: the refund reaches the phone that already holds the place.
test('a full refund ends the place and frees it in Zoom; an open page is refused; the same person can buy again and join', async ({ browser, baseURL, request }) => {
  test.setTimeout(240_000)
  const { orderId, sessionId, eventId, session } = await pendingOrder('refundedheld', {
    start_time: new Date(Date.now() + 60 * 60_000).toISOString(),
    in_person_capacity: 10,
  })
  const code = randomBytes(4).toString('hex').toUpperCase()
  const { error } = await run.sb.rpc('fulfill_ticket_order_v2', {
    p_order_id: orderId, p_session_id: sessionId, p_codes: [{ unlock_code: code, qr_token: randomBytes(16).toString('hex') }],
  })
  expect(error).toBeNull()

  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': run.ip() } })
  const page = await context.newPage()
  await page.goto(`/events/${eventId}/join?lang=en`)
  await page.getByRole('textbox', { name: 'Ticket code' }).fill(code)
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: 'Continue (entries: 1)' }).click()
  await expect(page.getByText('Your place')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('button', { name: 'Join the meeting' })).toBeVisible()

  // 2612-DEV-1055: no link was emailed to someone who typed their code, so the page does not claim one.
  const mine = page.getByTestId('my-place')
  await expect(mine).toContainText('Email for this place:')
  await expect(mine).not.toContainText('We sent your link')
  await mine.getByRole('button', { name: 'Email me my link' }).click()
  await run.emailsTo(run.email('refundedheld'))
  await page.reload()
  await expect(mine).toContainText('We sent your link to')
  await expect(mine.getByRole('button', { name: 'Send it again' })).toBeVisible()

  const stale = await context.newPage()
  await stale.goto(`/events/${eventId}/join?lang=en`)
  await expect(stale.getByText('Your place')).toBeVisible()

  expect((await deliver(request, refund(orderId, 500, true))).status()).toBe(200)

  await page.reload()
  await expect(page.getByTestId('void-place')).toContainText('Paula Paid')
  await expect(page.getByTestId('void-place')).toContainText('This ticket is no longer valid.')
  await expect(page.getByRole('button', { name: 'Join the meeting' })).toHaveCount(0)
  await expect(page.getByText('Your place')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Buy a ticket' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

  // 2612-DEV-1053: the place is ended and Zoom has forgotten the registrant.
  const registrants = async () => (await run.state()).registrants.filter((r) => r.session === session).map((r) => r.email)
  expect(await registrants()).toEqual([])
  const places = async () => {
    const { data, error: placesError } = await run.sb.from('ticket_admissions').select('mode, status, attendee_email').eq('event_id', eventId).order('created_at')
    if (placesError) throw placesError
    return data
  }
  const email = run.email('refundedheld')
  expect(await places()).toEqual([{ mode: 'online', status: 'revoked', attendee_email: email }])

  // The page opened before the refund still has its buttons: the server refuses them.
  await stale.getByRole('button', { name: 'Fix my email' }).click()
  await stale.getByRole('textbox', { name: 'Your correct email' }).fill(run.email('sneaky'))
  await stale.getByRole('button', { name: 'Use this email' }).click()
  const refused = stale.getByTestId('my-place').getByRole('alert')
  await expect(refused).toHaveCount(1)
  await stale.getByTestId('switch-to-in_person').click()
  await stale.getByRole('alertdialog').getByRole('button').last().click()
  await expect(refused).toHaveCount(2, { timeout: 20_000 })
  expect(await places()).toEqual([{ mode: 'online', status: 'revoked', attendee_email: email }])
  expect(await registrants()).toEqual([])

  // Bought again for the same evening, with the same email.
  const again = `cs_e2e_${run.id}_again`
  const { data: first } = await run.sb.from('ticket_orders').select('product_id').eq('id', orderId).single()
  const { data: second, error: secondError } = await run.sb
    .from('ticket_orders')
    .insert({ product_id: first!.product_id, buyer_name: 'Paula Paid', buyer_email: email, total_cents: 500, quantity: 1, stripe_checkout_session_id: again })
    .select('id')
    .single()
  expect(secondError).toBeNull()
  const newCode = randomBytes(4).toString('hex').toUpperCase()
  const { error: againError } = await run.sb.rpc('fulfill_ticket_order_v2', {
    p_order_id: second!.id, p_session_id: again, p_codes: [{ unlock_code: newCode, qr_token: randomBytes(16).toString('hex') }],
  })
  expect(againError).toBeNull()
  await page.getByRole('textbox', { name: 'Ticket code' }).fill(newCode)
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: 'Continue (entries: 1)' }).click()
  await expect(page.getByRole('button', { name: 'Join the meeting' })).toBeVisible({ timeout: 30_000 })
  expect(await registrants()).toEqual([email])
  await context.close()
})

// 2612-DEV-1055: a ticket covers a series for weeks, so an old link must not be a dead end.
test("a ticket's email links to its join page, and an evening that is over leads on to the next session", async ({ browser, baseURL }) => {
  const series = `e2e-${run.id}-series`
  const hours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString()
  const over = await run.event({ series_key: series, start_time: hours(-5), end_time: hours(-3) })
  const next = await run.event({ series_key: series, start_time: hours(24 * 7), end_time: hours(24 * 7 + 2) })
  await run.product(over.id, 'single')
  const { orderId, sessionId, eventId } = await pendingOrder('linked', { start_time: hours(24 * 3), end_time: hours(24 * 3 + 2) })
  const code = randomBytes(4).toString('hex').toUpperCase()
  const { error } = await run.sb.rpc('fulfill_ticket_order_v2', {
    p_order_id: orderId, p_session_id: sessionId, p_codes: [{ unlock_code: code, qr_token: randomBytes(16).toString('hex') }],
  })
  expect(error).toBeNull()

  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': run.ip() } })
  const page = await context.newPage()
  for (const [lang, text] of [['en', 'Go to the next session:'], ['bg', 'Към следващата сесия:']]) {
    await context.addCookies([{ name: 'tevd_lang', value: lang, url: baseURL! }])
    await page.goto(`/events/${over.id}/join`)
    await expect(page.getByRole('link', { name: text })).toHaveAttribute('href', `/events/${next.id}/join`)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  }

  await context.addCookies([{ name: 'tevd_lang', value: 'en', url: baseURL! }])
  await page.goto(`/events/${eventId}/join`)
  await page.getByRole('textbox', { name: 'Lost your code?' }).fill(run.email('linked'))
  await page.getByRole('button', { name: 'Send my ticket' }).click()
  const [email] = await run.emailsTo(run.email('linked'))
  expect(email.html).toContain(`/events/${eventId}/join"`)
  expect(email.html).toContain(code)
  // The event may say it is on Zoom; nothing links there.
  expect(email.html).not.toMatch(/(href|src)="[^"]*zoom/i)
  await context.close()
})
