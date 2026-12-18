import { expect, test } from '@playwright/test'
import { signInAndGoto } from './auth-helpers'
import { TicketRun, requireFakes } from './ticket-fixtures'

/**
 * 2612-DEV-986: a full event (R4, canvas answer 1). A guest asks for a place;
 * the admin presses "Let in" in the event hub; the guest is registered with
 * Zoom and gets the usual email. At 390px.
 */
const ADMIN_EMAIL = process.env.E2E_CLERK_ADMIN_EMAIL ?? 'e2e-admin-tevd-portal@example.com'

test.use({ viewport: { width: 390, height: 844 } })

const run = new TicketRun()
test.beforeAll(async ({ request }) => requireFakes(request))
test.afterAll(async () => run.cleanup())

test('a guest asks for a place on a full event and the admin lets them in', async ({ browser, baseURL, page }) => {
  test.setTimeout(240_000)
  const event = await run.event({ online_capacity: 0 })
  await run.product(event.id, 'free_registration')
  const email = run.email('waiting')

  const guest = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': run.ip() } })
  const form = await guest.newPage()
  await form.goto(`/events/${event.id}/register?lang=en`)
  await form.locator('#ticket-name').fill('Wanda Waiting')
  await form.locator('#ticket-email').fill(email)
  await form.locator('form button[type=submit]').click()
  await expect(form.getByText(/no places left/i)).toBeVisible({ timeout: 30_000 })
  await form.getByRole('button', { name: /request a place/i }).click()
  await expect(form.getByText(/your request is in/i)).toBeVisible({ timeout: 30_000 })
  await guest.close()

  const admission = async () => {
    const { data, error } = await run.sb.from('ticket_admissions').select('id, status').eq('event_id', event.id).single()
    if (error) throw error
    return data
  }
  expect((await admission()).status).toBe('waitlisted')
  // Waiting takes no place in Zoom and sends no join link.
  expect((await run.state()).registrants.filter((r) => r.session === event.session)).toEqual([])

  await signInAndGoto(page, ADMIN_EMAIL, `/admin/calendar/${event.id}`)
  await page.getByRole('tab', { name: 'People' }).click() // 2612-DEV-1076
  await page.getByRole('button', { name: 'Wanda Waiting' }).first().click()
  const sheet = page.getByRole('dialog')
  await sheet.getByRole('button', { name: 'Let in' }).click()
  await page.getByRole('button', { name: 'Confirm', exact: true }).click()

  await expect.poll(async () => (await admission()).status, { timeout: 30_000 }).toBe('active')
  await expect.poll(async () => (await run.state()).registrants.filter((r) => r.session === event.session).map((r) => `${r.email} ${r.status}`))
    .toEqual([`${email} approved`])
  const [mail] = await run.emailsTo(email, 1)
  expect(mail.html).toContain(`/events/${event.id}/join`)
})
