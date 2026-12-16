import { test, expect } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import { signInAndGoto } from './auth-helpers'

/**
 * 2612-DEV-1062: a signed-in member's emails follow the language they use on
 * the site. Writes one row on DEV, for the member the emails go to, and puts
 * back what was there. The write target is guarded by e2e/global-setup.ts.
 */
const MEMBER_EMAIL = process.env.E2E_CLERK_MEMBER_EMAIL ?? 'e2e-member-tevd-portal@example.com'

test.use({ viewport: { width: 390, height: 844 } })

test('switching the site language switches the email language @auth', async ({ page }) => {
  test.setTimeout(120_000)
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
  await signInAndGoto(page, MEMBER_EMAIL, '/profile')
  const profile = (await (await page.request.get('/api/profile')).json()) as { contact_email: string | null }
  const email = (profile.contact_email?.trim() || MEMBER_EMAIL).toLowerCase()
  const stored = async () => (await sb.from('email_languages').select('lang').eq('email', email).maybeSingle()).data?.lang ?? null
  const before = await stored()

  try {
    const url = new URL(page.url()).origin
    for (const lang of ['bg', 'en']) {
      await page.context().addCookies([{ name: 'tevd_lang', value: lang, url }])
      await page.reload()
      await expect.poll(stored, { timeout: 30_000 }).toBe(lang)
    }

    // A browser where nobody chose a language shows English, and changes nothing.
    await sb.from('email_languages').update({ lang: 'bg' }).eq('email', email)
    await page.context().clearCookies({ name: 'tevd_lang' })
    await page.evaluate(() => localStorage.removeItem('tevd-email-lang'))
    const answered = page.waitForResponse('**/api/profile/language')
    await page.reload()
    expect((await answered).status()).toBe(200)
    expect(await stored()).toBe('bg')

    // Same member, same language: nothing is sent again.
    let calls = 0
    page.on('request', (r) => { if (r.url().endsWith('/api/profile/language')) calls++ })
    await page.reload()
    await page.waitForLoadState('networkidle')
    expect(calls).toBe(0)
  } finally {
    if (before === null) await sb.from('email_languages').delete().eq('email', email)
    else await sb.from('email_languages').upsert({ email, lang: before })
  }
})
