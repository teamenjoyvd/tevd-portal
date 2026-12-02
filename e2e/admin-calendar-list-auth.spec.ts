import { expect, test } from '@playwright/test'
import { signInAndGoto } from './auth-helpers'
import { TicketRun } from './ticket-fixtures'

/**
 * 2612-DEV-990: the admin event list says an event came from Zoom and what a
 * ticket costs, and every row opens its event hub. At 390px.
 */
const ADMIN_EMAIL = process.env.E2E_CLERK_ADMIN_EMAIL ?? 'e2e-admin-tevd-portal@example.com'

test.use({ viewport: { width: 390, height: 844 } })

const run = new TicketRun()
test.afterAll(async () => run.cleanup())

test('a Zoom event shows its source and price, and its row opens the event hub', async ({ page }) => {
  const event = await run.event({ start_time: new Date(Date.now() + 2 * 86_400_000).toISOString(), end_time: new Date(Date.now() + 2 * 86_400_000 + 3_600_000).toISOString() })
  await run.product(event.id, 'free_registration')
  await run.product(event.id, 'single')

  await signInAndGoto(page, ADMIN_EMAIL, '/admin/calendar')
  const row = page.locator('div.px-5.py-4').filter({ hasText: event.title })
  await expect(row).toBeVisible({ timeout: 15_000 })
  await expect(row.getByText('Zoom', { exact: true })).toBeVisible()
  await expect(row.getByText('5,00 €', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal overflow at 390px').toBeLessThanOrEqual(390)

  await row.getByRole('link', { name: 'Event hub' }).click()
  await page.waitForURL(`**/admin/calendar/${event.id}`)
  await expect(page.getByRole('heading', { name: event.title })).toBeVisible({ timeout: 15_000 })
})
