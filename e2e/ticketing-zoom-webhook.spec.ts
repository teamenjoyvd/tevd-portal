import { expect, test, type APIRequestContext } from '@playwright/test'
import { createHmac } from 'crypto'
import { TicketRun, requireFakes, seedFreePlace } from './ticket-fixtures'
import { E2E_ZOOM_WEBHOOK_SECRET } from './fakes/config.mjs'

/**
 * 2612-DEV-986: what Zoom's webhook does, through the real route and its
 * signature check:
 * - the URL check Zoom runs when the endpoint is saved;
 * - a person entering and leaving the meeting (the "in the meeting" stage);
 * - a webinar deleted in Zoom leaving Needs attention.
 * Webinars Zoom creates or changes are re-read from Zoom. The fake serves one
 * webinar, which the other ticketing specs use, so that path stays unit-tested
 * (webinar-events.test.ts).
 */
const run = new TicketRun()
const RUN = String(Date.now()).slice(-8)
const DELETED_ID = `8${RUN}1`

test.beforeAll(async ({ request }) => requireFakes(request))
test.afterAll(async () => {
  await run.sb.from('zoom_webinar_discoveries').delete().eq('webinar_id', DELETED_ID)
  await run.cleanup()
})

const hmac = (text: string, secret = E2E_ZOOM_WEBHOOK_SECRET) => createHmac('sha256', secret).update(text).digest('hex')

async function deliver(request: APIRequestContext, body: unknown, opts: { secret?: string; ageS?: number } = {}) {
  const raw = JSON.stringify(body)
  const timestamp = String(Math.floor(Date.now() / 1000) - (opts.ageS ?? 0))
  return request.post('/api/webhooks/zoom', {
    data: raw,
    headers: {
      'content-type': 'application/json',
      'x-zm-request-timestamp': timestamp,
      'x-zm-signature': `v0=${hmac(`v0:${timestamp}:${raw}`, opts.secret)}`,
    },
  })
}

const participant = (event: 'joined' | 'left', ref: string, at: Date) => ({
  event: `webinar.participant_${event}`,
  payload: { object: { participant: { registrant_id: ref, [event === 'joined' ? 'join_time' : 'leave_time']: at.toISOString() } } },
})

test('Zoom’s URL check is answered with the signed token; a bad or stale signature is refused', async ({ request }) => {
  const check = { event: 'endpoint.url_validation', payload: { plainToken: `e2e-${RUN}` } }
  const res = await deliver(request, check)
  expect(res.status()).toBe(200)
  expect(await res.json()).toEqual({ plainToken: `e2e-${RUN}`, encryptedToken: hmac(`e2e-${RUN}`) })

  expect((await deliver(request, check, { secret: 'wrong' })).status()).toBe(401)
  expect((await deliver(request, check, { ageS: 600 })).status()).toBe(401)
  const unsigned = await request.post('/api/webhooks/zoom', { data: JSON.stringify(check), headers: { 'content-type': 'application/json' } })
  expect(unsigned.status()).toBe(401)
})

test('entering and leaving the meeting is recorded once; coming back clears the departure', async ({ request }) => {
  const event = await run.event()
  await run.product(event.id, 'free_registration')
  const { admissionId } = await seedFreePlace(run.sb, { eventId: event.id, name: 'Mia Meeting', email: run.email('mia'), mode: 'online' })
  const ref = `e2e-${run.id}-mia`
  const { error } = await run.sb.from('ticket_admissions').update({ zoom_ref: ref, status: 'active' }).eq('id', admissionId)
  expect(error).toBeNull()
  const row = async () => {
    const { data, error: readError } = await run.sb.from('ticket_admissions').select('attended_online_at, zoom_left_at').eq('id', admissionId).single()
    if (readError) throw readError
    return { joined: data.attended_online_at && Date.parse(data.attended_online_at), left: data.zoom_left_at && Date.parse(data.zoom_left_at) }
  }
  const t0 = new Date(Date.now() - 30 * 60_000)
  const t1 = new Date(t0.getTime() + 10 * 60_000)
  const t2 = new Date(t0.getTime() + 15 * 60_000)

  expect((await deliver(request, participant('joined', ref, t0))).status()).toBe(200)
  expect(await row()).toEqual({ joined: t0.getTime(), left: null })
  // A redelivery or a second join keeps the first time.
  expect((await deliver(request, participant('joined', ref, t1))).status()).toBe(200)
  expect((await row()).joined).toBe(t0.getTime())

  expect((await deliver(request, participant('left', ref, t1))).status()).toBe(200)
  expect(await row()).toEqual({ joined: t0.getTime(), left: t1.getTime() })
  expect((await deliver(request, participant('joined', ref, t2))).status()).toBe(200)
  expect(await row()).toEqual({ joined: t0.getTime(), left: null })

  // Someone Zoom knows but the portal does not changes nothing.
  expect((await deliver(request, participant('joined', `e2e-${run.id}-stranger`, t0))).status()).toBe(200)
})

test('a webinar deleted in Zoom leaves Needs attention', async ({ request }) => {
  const { error } = await run.sb.from('zoom_webinar_discoveries').insert({
    webinar_id: DELETED_ID, topic: 'E2E deleted webinar', webinar_type: 5, status: 'new',
    start_time: new Date(Date.now() + 86_400_000).toISOString(),
  })
  expect(error).toBeNull()
  const res = await deliver(request, { event: 'webinar.deleted', payload: { object: { id: DELETED_ID } } })
  expect(res.status()).toBe(200)
  // The work runs after the answer to Zoom.
  await expect.poll(async () => {
    const { data } = await run.sb.from('zoom_webinar_discoveries').select('webinar_id').eq('webinar_id', DELETED_ID)
    return data?.length
  }, { timeout: 15_000 }).toBe(0)
})
