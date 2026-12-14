import { expect, test } from '@playwright/test'
import { TicketRun, requireFakes, seedFreePlace } from './ticket-fixtures'

/**
 * 2612-DEV-1026 (ADR-024): /bp opens the current Monday session until it ends,
 * then the next; a cancelled one is skipped; nothing found is a message, never
 * an error. Capacity shows as open, filling up or full, with no count. Each
 * test opens its own series (?series=e2e-…, honoured only on the E2E server).
 */
test.use({ viewport: { width: 390, height: 844 } })

const run = new TicketRun()
test.beforeAll(async ({ request }) => requireFakes(request))
test.afterAll(async () => run.cleanup())

const H = 3_600_000
let n = 0
const series = () => `e2e-bp-${run.id}-${n++}`

/** A free session of `key`, starting `fromNowH` hours from now. */
async function session(key: string, fromNowH: number, fields: Record<string, unknown> = {}) {
  const start = Date.now() + fromNowH * H
  const event = await run.event({
    series_key: key, online_capacity: 100,
    start_time: new Date(start).toISOString(), end_time: new Date(start + 1.5 * H).toISOString(), ...fields,
  })
  await run.product(event.id, 'free_registration')
  return event
}

async function fillWith(eventId: string, count: number) {
  for (let i = 0; i < count; i++) {
    await seedFreePlace(run.sb, { eventId, name: `Seat ${i}`, email: run.email(`seat-${eventId.slice(0, 6)}-${i}`), mode: 'online' })
  }
}

test('between sessions it says the next date is coming soon', async ({ page }) => {
  const res = await page.goto(`/bp?series=${series()}&lang=en`)
  expect(res?.status()).toBe(200)
  await expect(page.getByTestId('bp-none')).toContainText('The next date is coming soon')
  await expect(page.locator('form')).toHaveCount(0)
})

test('a guest registers for the current session; a cancelled Monday is skipped', async ({ browser, baseURL }) => {
  test.setTimeout(120_000)
  const key = series()
  await session(key, 1, { cancelled_at: new Date().toISOString(), cancelled_source: 'admin', cancel_finalise_at: new Date().toISOString() })
  const next = await session(key, 168)
  await session(key, 336)
  const context = await browser.newContext({ baseURL, extraHTTPHeaders: { 'x-forwarded-for': run.ip() }, viewport: { width: 390, height: 844 } })
  const page = await context.newPage()

  await page.goto(`/bp?series=${key}&lang=en`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(next.title)
  await expect(page.getByTestId('bp-fill')).toHaveAttribute('data-fill', 'open')
  await expect(page.getByTestId('bp-fill')).toHaveText('Places available')
  await page.locator('#ticket-name').fill('Bea Preview')
  await page.locator('#ticket-email').fill(run.email('bp-guest'))
  await page.locator('form button[type=submit]').click()
  await expect(page.getByText('You are registered.')).toBeVisible({ timeout: 30_000 })

  const { data } = await run.sb.from('ticket_admissions').select('event_id, mode').eq('attendee_email', run.email('bp-guest'))
  expect(data).toEqual([{ event_id: next.id, mode: 'online' }])
  // 2612-DEV-1042: the personal join link is on the page too, for the place just taken.
  const { data: place } = await run.sb.from('ticket_admissions').select('id').eq('attendee_email', run.email('bp-guest')).single()
  await expect(page.getByTestId('personal-join-link')).toHaveValue(new URL(`/events/${next.id}/join?a=${place?.id}`, baseURL).href)
  await expect(page.getByRole('button', { name: 'Copy' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await context.close()
})

test('the current session stays open until it ends', async ({ page }) => {
  const key = series()
  const now = await session(key, -0.5)
  await session(key, 168)
  await page.goto(`/bp?series=${key}&lang=en`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(now.title)
})

test('30 registrations show filling up, with no count', async ({ page }) => {
  test.setTimeout(120_000)
  const key = series()
  const s = await session(key, 24)
  await fillWith(s.id, 30)
  await page.goto(`/bp?series=${key}&lang=en`)
  await expect(page.getByTestId('bp-fill')).toHaveAttribute('data-fill', 'filling')
  await expect(page.getByTestId('bp-fill')).toHaveText('Filling up')
  // No count anywhere. The random title, the date and the time can hold "30"
  // themselves, so they are taken out before looking.
  const shown = (await page.locator('body').innerText())
    .replaceAll(s.title, '')
    .replace(/\d{2}\.\d{2}\.\d{4}/g, '')
    .replace(/\d{1,2}:\d{2}/g, '')
  expect(shown).not.toMatch(/\b30\b/)
  await expect(page.locator('form')).toHaveCount(1)
})

test('a full session shows full and takes no registration', async ({ page }) => {
  const key = series()
  const s = await session(key, 24, { online_capacity: 2 })
  await fillWith(s.id, 2)
  await page.goto(`/bp?series=${key}&lang=en`)
  await expect(page.getByTestId('bp-fill')).toHaveAttribute('data-fill', 'full')
  await expect(page.getByText('This session is full.')).toBeVisible()
  await expect(page.locator('form')).toHaveCount(0)
})
