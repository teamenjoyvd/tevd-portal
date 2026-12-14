import { expect, test } from '@playwright/test'
import { TicketRun, requireFakes } from './ticket-fixtures'

/**
 * 2612-DEV-1029 (ADR-024): a guest who asked to be remembered comes back the
 * next Monday on the same phone: "Welcome back" and one tap registers them,
 * the lead counts it as a return, and the owner's invites show "Back again".
 */
test.use({ viewport: { width: 390, height: 844 } })

const run = new TicketRun()
const H = 3_600_000
test.beforeAll(async ({ request }) => requireFakes(request))
test.afterAll(async () => run.cleanup())

async function session(key: string, fromNowH: number) {
  const start = Date.now() + fromNowH * H
  const event = await run.event({
    series_key: key, online_capacity: 100,
    start_time: new Date(start).toISOString(), end_time: new Date(start + 1.5 * H).toISOString(),
  })
  await run.product(event.id, 'free_registration')
  return event
}

test('a remembered guest is welcomed back and registers in one tap', async ({ browser, baseURL }) => {
  test.setTimeout(120_000)
  const key = `e2e-bpr-${run.id}`
  const first = await session(key, 2)
  const next = await session(key, 170)
  const email = run.email('bp-return')
  const context = await browser.newContext({ baseURL, extraHTTPHeaders: { 'x-forwarded-for': run.ip() }, viewport: { width: 390, height: 844 } })
  const page = await context.newPage()

  await page.goto(`/bp?series=${key}&lang=en`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(first.title)
  await page.locator('#ticket-name').fill('Lena Return')
  await page.locator('#ticket-email').fill(email)
  await page.getByLabel('Remember me on this device').check()
  await page.locator('form button[type=submit]').click()
  await expect(page.getByText(/You are registered|We sent/).first()).toBeVisible({ timeout: 30_000 })

  // The first Monday is over: /bp opens the next one.
  const past = Date.now() - 3 * H
  const { error } = await run.sb.from('calendar_events')
    .update({ start_time: new Date(past).toISOString(), end_time: new Date(past + 1.5 * H).toISOString() }).eq('id', first.id)
  if (error) throw error

  await page.goto(`/bp?series=${key}&lang=en`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(next.title)
  await expect(page.getByTestId('bp-welcome')).toHaveText('Welcome back, Lena')
  await expect(page.locator('#ticket-email')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.locator('form button[type=submit]').click()
  await expect(page.getByText(/You are registered|We sent/).first()).toBeVisible({ timeout: 30_000 })

  const { data: places } = await run.sb.from('ticket_admissions').select('event_id').ilike('attendee_email', email)
  expect(new Set(places?.map((p) => p.event_id))).toEqual(new Set([first.id, next.id]))
  const { data: history } = await run.sb.rpc('series_place_history', { p_series: key, p_emails: [email] })
  expect(history).toHaveLength(2)
  const { data: lead } = await run.sb.from('leads').select('id').eq('email', email).single()
  await expect.poll(async () => {
    const { data } = await run.sb.from('bp_journey').select('result').eq('lead_id', lead!.id).eq('step', 'result').order('at')
    return (data ?? []).map((r) => r.result)
  }, { timeout: 15_000 }).toEqual(['new', 'returning'])
  await context.close()
})
