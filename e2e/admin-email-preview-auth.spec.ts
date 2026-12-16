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

  test('sends the whole set, stops when told to, and continues from there', async ({ page }) => {
    test.setTimeout(120_000)
    const asked: string[] = []
    await page.route('**/api/admin/settings/email/test', async (route) => {
      const { id, lang } = route.request().postDataJSON() as { id: string; lang: string }
      asked.push(`${lang} ${id}`)
      await route.fulfill({ json: { success: true, stop: asked.length === 3 } })
    })
    await signInAndGoto(page, ADMIN_EMAIL, '/admin/settings')
    await page.goto('/admin/settings?tab=preview')
    await page.getByLabel('Send a test to').fill('e2e-preview@example.com')
    await page.getByRole('button', { name: 'Send all in Bulgarian' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Sent 3 / 47' })).toContainText('Continue tomorrow')

    await page.reload()
    await page.getByRole('button', { name: 'Send all in Bulgarian (from number 4)' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Sent 47 / 47' })).toBeVisible({ timeout: 30_000 })
    expect(asked).toHaveLength(47)
    expect(new Set(asked).size).toBe(47)
    await expect(page.getByRole('button', { name: 'Send all in Bulgarian', exact: true })).toBeVisible()
  })

  // 2612-DEV-1072: the look of all 47, as a phone shows them.
  test('every email in both languages: nothing cut off, readable, images described', async ({ page }) => {
    test.setTimeout(300_000)
    await signInAndGoto(page, ADMIN_EMAIL, '/admin/settings')
    await page.goto('/admin/settings?tab=preview')
    const ids: string[] = []
    const problems: string[] = []
    const next = page.getByRole('button', { name: 'Next', exact: true })
    for (let n = 1; ; n++) {
      await expect(page.getByText(`${n} / 47`, { exact: true })).toBeVisible()
      for (const language of ['Български', 'English']) {
        const frame = page.getByRole('region', { name: language }).locator('iframe')
        await expect(frame.contentFrame().getByRole('heading').first()).toBeVisible()
        for (const p of await frame.evaluate(lookAt)) problems.push(`${n} ${language}: ${p}`)
      }
      ids.push(await page.getByTestId('subject-bg').innerText())
      if (await next.isDisabled()) break
      await next.click()
    }
    expect(ids).toHaveLength(47)
    expect(problems).toEqual([])
  })
})

/** Runs in the page. What a person would see wrong in one email. */
function lookAt(el: Element): string[] {
  const doc = (el as HTMLIFrameElement).contentDocument
  if (doc === null) return ['no email']
  const view = doc.defaultView ?? window
  const width = doc.documentElement.clientWidth
  const rgb = (s: string) => {
    const [r, g, b, a = 1] = (s.match(/[\d.]+/g) ?? []).map(Number)
    return a === 0 ? null : [r, g, b]
  }
  const light = (c: number[]) => {
    const [r, g, b] = c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const behind = (start: Element) => {
    for (let e: Element | null = start; e !== null; e = e.parentElement) {
      const c = rgb(view.getComputedStyle(e).backgroundColor)
      if (c !== null) return c
    }
    return [255, 255, 255]
  }
  const out: string[] = []
  if (doc.documentElement.scrollWidth > width) out.push('wider than the screen')
  for (const img of doc.images) if (!img.hasAttribute('alt')) out.push('an image has no description')
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = (node.textContent ?? '').trim()
    const parent = node.parentElement
    if (text === '' || parent === null) continue
    const range = doc.createRange()
    range.selectNodeContents(node)
    const box = range.getBoundingClientRect()
    if (!parent.checkVisibility() || box.width === 0 || box.height < 5) continue
    const style = view.getComputedStyle(parent)
    const [a, b] = [light(rgb(style.color) ?? [0, 0, 0]), light(behind(parent))]
    const contrast = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
    if (box.right > width + 1) out.push(`cut off: ${text}`)
    if (contrast < 4.5) out.push(`hard to read (${contrast.toFixed(1)}): ${text}`)
    if (parseFloat(style.fontSize) < 13) out.push(`too small: ${text}`)
  }
  return out
}
