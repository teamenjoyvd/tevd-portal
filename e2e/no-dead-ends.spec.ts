import { test, expect, type Page } from '@playwright/test'

/**
 * 2612-DEV-1080: pages outside the (dashboard) layout have no site header.
 * Each must still lead back to the website, or a visitor who lands there from
 * an email or a shared link is stuck. Read-only: safe against any target.
 */

// An id no event has: the join page shows its "link no longer works" state.
const NO_EVENT = '00000000-0000-4000-8000-000000000000'

async function expectHomeLink(page: Page) {
  const home = page.getByTestId('brand-home').or(page.getByTestId('back-to-site')).first()
  await expect(home).toBeVisible()
  await expect(home).toHaveAttribute('href', '/')
}

const PAGES: { name: string; path: string; status?: number }[] = [
  { name: 'sign-in', path: '/sign-in' },
  { name: 'sign-up', path: '/sign-up' },
  { name: 'ERC 2026 guide', path: '/erc2026' },
  { name: 'Business Preview', path: '/bp' },
  { name: 'join, unknown event', path: `/events/${NO_EVENT}/join` },
  // A public page that calls notFound(): the app's not-found page. (An unknown
  // address sends a guest to sign-in, covered above.)
  { name: 'not found', path: `/events/${NO_EVENT}/register`, status: 404 },
]

for (const { name, path, status } of PAGES) {
  test(`${name} links back to the website`, async ({ page }) => {
    const response = await page.goto(path)
    expect(response?.status()).toBe(status ?? 200)
    await expectHomeLink(page)
  })
}

test('the logo on a bare page goes to the home page', async ({ page }) => {
  await page.goto(`/events/${NO_EVENT}/join`)
  await page.getByTestId('brand-home').click()
  await expect(page).toHaveURL(/\/$/)
})
