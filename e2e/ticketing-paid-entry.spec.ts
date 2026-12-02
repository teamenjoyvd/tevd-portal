import { expect, test } from '@playwright/test'
import { TicketRun, requireFakes } from './ticket-fixtures'

/**
 * 2612-DEV-992: someone opening a paid event's register or share link is
 * offered a ticket first; entering a code is for those who already have one.
 * At 390px, no sign-in.
 */
test.use({ viewport: { width: 390, height: 844 } })

const run = new TicketRun()
test.beforeAll(async ({ request }) => requireFakes(request))
test.afterAll(async () => run.cleanup())

test('a paid event’s register link opens the buy page, which leads on to code entry with Buy still first', async ({ page }) => {
  const start = Date.now() + 2 * 86_400_000
  const event = await run.event({ start_time: new Date(start).toISOString(), end_time: new Date(start + 3_600_000).toISOString() })
  await run.product(event.id, 'single')

  await page.goto(`/events/${event.id}/register?lang=en`)
  await page.waitForURL(`**/events/${event.id}/buy`)
  const haveTicket = page.getByRole('link', { name: 'Already have a ticket? Enter its code' })
  await expect(haveTicket).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

  await haveTicket.click()
  await page.waitForURL(`**/events/${event.id}/join`)
  const buy = page.getByRole('link', { name: 'Buy a ticket' })
  await expect(buy).toHaveCount(1)
  await expect(page.getByText('Already have a ticket?', { exact: true })).toBeVisible()
  // Buy comes before the code field on the page.
  const order = await page.evaluate(() => {
    const link = [...document.querySelectorAll('a')].find((a) => a.textContent === 'Buy a ticket')
    const input = document.querySelector('main input')
    return link && input ? link.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING : 0
  })
  expect(order).toBeTruthy()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})
