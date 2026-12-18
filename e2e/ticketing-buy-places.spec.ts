import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { TicketRun, requireFakes } from './ticket-fixtures'

/**
 * 2612-DEV-1078: a single ticket is for one evening, online or in the room, and
 * is sold only for a way in with a place left; when none is left the buy page
 * says sold out and links the next evening. A pack holds no place. At 390px, no sign-in.
 */
test.use({ viewport: { width: 390, height: 844 } })

const run = new TicketRun()
test.beforeAll(async ({ request }) => requireFakes(request))
test.afterAll(async () => run.cleanup())

const DAY = 86_400_000
const at = (days: number) => {
  const start = Date.now() + days * DAY
  return { start_time: new Date(start).toISOString(), end_time: new Date(start + 2 * 3_600_000).toISOString() }
}
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

test('both ways in with places: the single asks how, the pack says it keeps no place', async ({ page }) => {
  const event = await run.event({ ...at(2), location: 'Sofia', in_person_capacity: 30, online_capacity: 100 })
  await run.product(event.id, 'single')
  await run.product(event.id, 'pack')

  await page.goto(`/events/${event.id}/buy?lang=en`)
  const how = page.getByRole('group', { name: 'How will you join?' })
  await expect(how.getByRole('radio', { name: 'Online (Zoom)' })).toBeChecked()
  await how.getByText('In the room').click()
  await expect(how.getByRole('radio', { name: 'In the room' })).toBeChecked()
  await expect(page.getByText('This ticket is for this evening. Your place is kept for you.')).toBeVisible()
  await fits(page)

  await page.getByRole('radio', { name: /Ticket pack/ }).check()
  await expect(page.getByRole('group', { name: 'How will you join?' })).toHaveCount(0)
  await expect(page.getByText(/A pack keeps no place/)).toBeVisible()
  await fits(page)

  // 2612-DEV-1080: the page has no site header, but the logo and the foot link both lead home.
  await expect(page.getByTestId('brand-home')).toHaveAttribute('href', '/')
  await expect(page.getByTestId('back-to-site')).toHaveText('← Back to the website')
  await expect(page.getByTestId('back-to-site')).toHaveAttribute('href', '/')
})

test('a full room leaves only online, and says so', async ({ page }) => {
  const event = await run.event({ ...at(2), location: 'Sofia', in_person_capacity: 0, online_capacity: 100 })
  await run.product(event.id, 'single')

  await page.goto(`/events/${event.id}/buy?lang=en`)
  const how = page.getByRole('group', { name: 'How will you join?' })
  await expect(how.getByRole('radio')).toHaveCount(1)
  await expect(how.getByRole('radio', { name: 'Online (Zoom)' })).toBeChecked()
  await expect(how.getByText('The room is full.')).toBeVisible()
  await fits(page)
})

test('both full: sold out, with the next evening one tap away', async ({ page }) => {
  const series = `e2e-hold-${randomUUID().slice(0, 8)}`
  const full = await run.event({ ...at(2), series_key: series, location: 'Sofia', in_person_capacity: 0, online_capacity: 0 })
  const next = await run.event({ ...at(9), series_key: series, location: 'Sofia', in_person_capacity: 30, online_capacity: 100 })
  await run.product(full.id, 'single')
  await run.product(next.id, 'single')

  await page.goto(`/events/${full.id}/buy?lang=en`)
  await expect(page.getByText('Sold out. There are no places left for this evening.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Continue to payment' })).toHaveCount(0)
  await fits(page)
  await page.getByRole('link', { name: /Tickets for the next one/ }).click()
  await page.waitForURL(`**/events/${next.id}/buy`)
  await expect(page.getByRole('group', { name: 'How will you join?' })).toBeVisible()
})
