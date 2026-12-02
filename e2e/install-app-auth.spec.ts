import { expect, test } from '@playwright/test'
import { signInAndGoto } from './auth-helpers'

/**
 * 2612-DEV-986: the portal installs like an app (2612-DEV-978). The manifest
 * and its icons are served; a signed-in member on an iPhone sees how to add it
 * to the home screen, and "Not now" keeps it away.
 */
const MEMBER_EMAIL = process.env.E2E_CLERK_MEMBER_EMAIL ?? 'e2e-member-tevd-portal@example.com'
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'

test('the manifest opens the portal full screen and every icon it names is served', async ({ request }) => {
  const res = await request.get('/manifest.webmanifest')
  expect(res.status()).toBe(200)
  const manifest = await res.json()
  expect(manifest).toMatchObject({ start_url: '/', display: 'standalone', name: 'teamenjoyVD' })
  expect(manifest.icons.map((i: { purpose: string }) => i.purpose)).toEqual(expect.arrayContaining(['any', 'maskable']))
  for (const icon of manifest.icons as { src: string }[]) {
    const file = await request.get(icon.src)
    expect(file.status(), icon.src).toBe(200)
    expect(file.headers()['content-type'], icon.src).toContain('image/png')
  }
  expect((await request.get('/apple-icon.png')).status()).toBe(200)
})

test.describe('install hint on an iPhone @auth', () => {
  test.use({ viewport: { width: 390, height: 844 }, userAgent: IPHONE_UA, hasTouch: true, isMobile: true })

  test('a member sees how to add the app, and "Not now" keeps it away', async ({ page }) => {
    await signInAndGoto(page, MEMBER_EMAIL, '/')
    const hint = page.getByTestId('install-hint')
    await expect(hint).toBeVisible({ timeout: 30_000 })
    await expect(hint).toContainText('Install the app')
    const width = await page.evaluate(() => document.documentElement.scrollWidth)
    expect(width).toBeLessThanOrEqual(390)

    await hint.getByRole('button', { name: 'Not now' }).click()
    await expect(hint).toHaveCount(0)
    expect(await page.evaluate(() => localStorage.getItem('tevd-install-dismissed'))).toBe('1')
    await page.reload()
    // The hint is decided after the page hydrates: let it settle before checking it stays away.
    await page.waitForLoadState('networkidle')
    await expect(page.getByTestId('install-hint')).toHaveCount(0)
  })
})

test.describe('install hint on a desktop browser @auth', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('nothing is offered where the browser has no install', async ({ page }) => {
    await signInAndGoto(page, MEMBER_EMAIL, '/')
    await page.waitForLoadState('networkidle')
    await expect(page.getByTestId('install-hint')).toHaveCount(0)
  })
})
