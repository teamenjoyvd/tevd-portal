import { test, expect } from '@playwright/test'
import { signInAndGoto } from './auth-helpers'

/** 2612-DEV-1060: an admin sees every email in both languages, and can send one as a test (2612-DEV-1070). */
const ADMIN_EMAIL = process.env.E2E_CLERK_ADMIN_EMAIL ?? 'e2e-admin-tevd-portal@example.com'

test.use({ viewport: { width: 390, height: 844 } })

test.describe('email preview @auth', () => {
  test('shows an email in both languages, whole, and steps to the next', async ({ page }) => {
    // signInAndGoto compares the bare path, so the tab is opened after it.
    await signInAndGoto(page, ADMIN_EMAIL, '/admin/settings')
    await page.goto('/admin/settings?tab=preview&email=payment-declined')

    const frame = (language: string) => page.getByRole('region', { name: language }).locator('iframe')
    await expect(page.getByTestId('subject-bg')).toContainText('Плащането ви не е одобрено')
    await expect(page.getByTestId('subject-en')).toContainText('Your payment was declined')
    await expect(frame('Български').contentFrame().getByRole('heading')).toHaveText('Плащането ви не е одобрено')
    await expect(frame('English').contentFrame().getByRole('heading')).toHaveText('Your payment was declined')

    // The frame is as tall as the email: nothing is cut off, nothing scrolls inside.
    for (const language of ['Български', 'English']) {
      const size = await frame(language).evaluate((el: HTMLIFrameElement) => {
        const body = el.contentDocument?.body
        return { frame: el.clientHeight, email: body?.offsetHeight ?? 0, width: el.clientWidth, emailWidth: el.contentDocument?.documentElement.scrollWidth ?? 0 }
      })
      expect(size.email).toBeGreaterThan(200)
      expect(Math.abs(size.frame - size.email)).toBeLessThanOrEqual(2)
      expect(size.emailWidth).toBeLessThanOrEqual(size.width)
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow).toBeLessThanOrEqual(0)

    await page.getByRole('button', { name: 'Next', exact: true }).click()
    await expect(page).toHaveURL(/email=trip-approved/)
    await expect(page.getByTestId('subject-en')).toContainText('Your place is confirmed')
  })

  test('sends the email on screen to the address typed, and remembers it', async ({ page }) => {
    // Answered here: this run must not depend on whether the server's email is faked.
    const asked: unknown[] = []
    await page.route('**/api/admin/settings/email/test', async (route) => {
      asked.push(route.request().postDataJSON())
      await route.fulfill({ json: { success: true } })
    })
    await signInAndGoto(page, ADMIN_EMAIL, '/admin/settings')
    await page.goto('/admin/settings?tab=preview&email=reminder-online')
    const to = page.getByLabel('Send a test to')
    await to.fill('e2e-preview@example.com')
    await page.getByRole('button', { name: 'Send in Bulgarian' }).click()
    await expect(page.getByText('Test sent to e2e-preview@example.com')).toBeVisible()
    expect(asked).toEqual([{ id: 'reminder-online', lang: 'bg', to: 'e2e-preview@example.com' }])

    await page.reload()
    await expect(to).toHaveValue('e2e-preview@example.com')
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow).toBeLessThanOrEqual(0)
  })
})
