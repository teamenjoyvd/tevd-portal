import { expect, test, type Page } from '@playwright/test'
import { TicketRun, requireFakes } from './ticket-fixtures'

/**
 * 2612-DEV-986: what a guest does on their own phone, with no account:
 * - one-tap registration once they asked to be remembered (2612-DEV-980);
 * - on the join page, resending, correcting and cancelling their place.
 * Needs no sign-in.
 */
test.use({ viewport: { width: 390, height: 844 } })

const run = new TicketRun()
test.beforeAll(async ({ request }) => requireFakes(request))
test.afterAll(async () => run.cleanup())

async function freeEvent(fields: Record<string, unknown> = {}): Promise<{ id: string; session: string }> {
  const event = await run.event(fields)
  await run.product(event.id, 'free_registration')
  return event
}

async function registered(page: Page): Promise<void> {
  await expect(page.getByText('You are registered.')).toBeVisible({ timeout: 30_000 })
}

async function registrants(session: string) {
  return (await run.state()).registrants.filter((r) => r.session === session)
}

test('a guest who ticks "Remember me" registers for the next event in one tap, until "Not you?"', async ({ browser, baseURL }) => {
  test.setTimeout(240_000)
  const [first, second, third] = [await freeEvent(), await freeEvent(), await freeEvent()]
  const email = run.email('remembered')
  const context = await browser.newContext({ baseURL, extraHTTPHeaders: { 'x-forwarded-for': run.ip() } })
  const page = await context.newPage()

  await page.goto(`/events/${first.id}/register?lang=en`)
  const remember = page.getByRole('checkbox', { name: 'Remember me on this device' })
  await expect(remember).not.toBeChecked()
  await page.locator('#ticket-name').fill('Rita Remembered')
  await page.locator('#ticket-email').fill(email)
  await remember.check()
  await page.locator('form button[type=submit]').click()
  await registered(page)

  await page.goto(`/events/${second.id}/register?lang=en`)
  const known = page.getByTestId('known-guest')
  await expect(known).toContainText('Rita Remembered')
  await expect(known).toContainText(email)
  await expect(page.locator('#ticket-name')).toHaveCount(0)
  await page.locator('form button[type=submit]').click()
  await registered(page)
  await expect.poll(async () => (await registrants(second.session)).map((r) => r.email)).toEqual([email])
  await run.emailsTo(email, 2)

  await page.goto(`/events/${third.id}/register?lang=en`)
  await page.getByTestId('known-guest').getByRole('button', { name: 'Not you?' }).click()
  await expect(page.locator('#ticket-name')).toHaveValue('')
  await expect(page.getByRole('checkbox', { name: 'Remember me on this device' })).not.toBeChecked()
  await page.reload()
  await expect(page.locator('#ticket-name')).toBeVisible()
  await expect(page.getByTestId('known-guest')).toHaveCount(0)
  expect(await registrants(third.session)).toEqual([])
  await context.close()
})

test('a guest is not remembered unless they tick the box, and cannot correct their email once it has started', async ({ browser, baseURL }) => {
  test.setTimeout(180_000)
  const [first, second] = [await freeEvent(), await freeEvent()]
  const context = await browser.newContext({ baseURL, extraHTTPHeaders: { 'x-forwarded-for': run.ip() } })
  const page = await context.newPage()
  await page.goto(`/events/${first.id}/register?lang=en`)
  await page.locator('#ticket-name').fill('Nora Notkept')
  await page.locator('#ticket-email').fill(run.email('notkept'))
  await page.locator('form button[type=submit]').click()
  await registered(page)

  await page.goto(`/events/${second.id}/register?lang=en`)
  await expect(page.locator('#ticket-name')).toBeVisible()
  await expect(page.getByTestId('known-guest')).toHaveCount(0)

  // The first event has started: the place is there, correcting the email is not.
  await page.goto(`/events/${first.id}/join?lang=en`)
  await expect(page.getByText('Your place')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Send it again' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Fix my email' })).toHaveCount(0)
  await context.close()
})

test('on the join page a guest resends their link, corrects their email, then cancels their place', async ({ browser, baseURL }) => {
  test.setTimeout(240_000)
  // Correcting the address re-registers in Zoom, so it is offered only before the start.
  const event = await freeEvent({
    start_time: new Date(Date.now() + 2 * 3_600_000).toISOString(),
    end_time: new Date(Date.now() + 3 * 3_600_000).toISOString(),
  })
  const typo = run.email('typo')
  const fixed = run.email('fixed')
  const context = await browser.newContext({ baseURL, extraHTTPHeaders: { 'x-forwarded-for': run.ip() } })
  const page = await context.newPage()

  await page.goto(`/events/${event.id}/register?lang=en`)
  await page.locator('#ticket-name').fill('Tom Typo')
  await page.locator('#ticket-email').fill(typo)
  await page.locator('form button[type=submit]').click()
  await registered(page)
  await run.emailsTo(typo, 1)
  await expect.poll(async () => (await registrants(event.session)).map((r) => `${r.email} ${r.status}`)).toEqual([`${typo} approved`])

  // This phone holds the place, so the join page shows it with no code or link.
  await page.goto(`/events/${event.id}/join?lang=en`)
  await expect(page.getByText('Your place')).toBeVisible()

  await page.getByRole('button', { name: 'Send it again' }).click()
  await expect(page.getByText('Sent. Check your inbox and spam folder.')).toBeVisible()
  await run.emailsTo(typo, 2)

  await page.getByRole('button', { name: 'Fix my email' }).click()
  await page.getByRole('textbox', { name: 'Your correct email' }).fill(fixed)
  await page.getByRole('button', { name: 'Use this email' }).click()
  await expect(page.getByText('Updated. A new link is on its way.')).toBeVisible({ timeout: 30_000 })
  const [mail] = await run.emailsTo(fixed, 1)
  expect(mail.html).toContain(`/events/${event.id}/join`)
  // Zoom ties a registrant to its email: the old one is deleted and a new one made.
  await expect.poll(async () => (await registrants(event.session)).map((r) => `${r.email} ${r.status}`)).toEqual([`${fixed} approved`])

  const { data: row, error } = await run.sb
    .from('ticket_admissions').select('id, attendee_email, status').eq('event_id', event.id).single()
  expect(error).toBeNull()
  expect(row).toMatchObject({ attendee_email: fixed, status: 'active' })

  await page.getByRole('button', { name: "I can't come — cancel my place" }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel my place' }).click()
  await expect.poll(async () => {
    const { data } = await run.sb.from('ticket_admissions').select('status, cancelled_at').eq('id', row!.id).single()
    return data?.status === 'revoked' && data.cancelled_at !== null
  }, { timeout: 20_000 }).toBe(true)
  await expect.poll(async () => registrants(event.session)).toEqual([])
  await context.close()
})
