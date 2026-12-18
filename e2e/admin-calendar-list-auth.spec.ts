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

/** 2612-DEV-1076 (ADR-026): one event's work on one page, in tabs, at 390px. */
test('the event page shows its tabs, and Edit comes back to it', async ({ page }) => {
  const start = Date.now() + 3 * 86_400_000
  const event = await run.event({ start_time: new Date(start).toISOString(), end_time: new Date(start + 3_600_000).toISOString() })
  await run.product(event.id, 'single')

  await signInAndGoto(page, ADMIN_EMAIL, `/admin/calendar/${event.id}`)
  // Not today, so no Door tab.
  await expect(page.getByRole('tab')).toHaveText(['Overview', 'People', 'Reminders'], { timeout: 15_000 })
  await expect(page.getByRole('button', { name: 'Cancel session' })).toBeVisible()
  for (const name of ['People', 'Reminders', 'Overview']) {
    await page.getByRole('tab', { name }).click()
    await expect(page.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true')
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `no overflow on ${name}`).toBeLessThanOrEqual(390)
  }

  await page.getByRole('link', { name: 'Edit event' }).click()
  const form = page.getByRole('dialog')
  // The title box by its placeholder: a ticketed event shows its price box first.
  await expect(form.getByPlaceholder('Title', { exact: true })).toHaveValue(event.title, { timeout: 15_000 })
  await page.keyboard.press('Escape')
  await page.waitForURL(`**/admin/calendar/${event.id}`)
  await expect(page.getByRole('heading', { name: event.title })).toBeVisible({ timeout: 15_000 })
})
