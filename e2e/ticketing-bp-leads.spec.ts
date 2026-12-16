import { randomUUID } from 'crypto'
import { expect, test, type Browser } from '@playwright/test'
import { TicketRun, requireFakes } from './ticket-fixtures'

/**
 * 2612-DEV-1027 (ADR-024): a member's personal link, /bp?s=<code>. The first
 * member whose link brings a person owns that lead for good; a return through
 * another member's link or plain /bp changes nothing; plain /bp alone is a
 * direct lead. The owner's link for that Monday is credited, so the usual
 * registered and attended notices reach them.
 */
test.use({ viewport: { width: 390, height: 844 } })
test.describe.configure({ mode: 'serial' })

const run = new TicketRun()
const H = 3_600_000
let key = ''
let eventId = ''
const members: { id: string; code: string; made: boolean }[] = []

test.beforeAll(async ({ request }) => {
  await requireFakes(request)
  key = `e2e-bpl-${run.id}`
  const start = Date.now() + 24 * H
  const event = await run.event({
    series_key: key, online_capacity: 100,
    start_time: new Date(start).toISOString(), end_time: new Date(start + 1.5 * H).toISOString(),
  })
  await run.product(event.id, 'free_registration')
  eventId = event.id
  // Two members of the DEV data set; their personal links, made here if missing.
  const { data: profiles, error } = await run.sb.from('profiles').select('id').neq('role', 'guest').not('abo_number', 'is', null).limit(2)
  if (error) throw error
  if ((profiles ?? []).length < 2) throw new Error('DEV needs two members for the /bp lead tests')
  for (const p of profiles ?? []) {
    const { data: link } = await run.sb.from('member_bp_links').select('code').eq('profile_id', p.id).maybeSingle()
    if (link !== null) {
      members.push({ id: p.id, code: link.code, made: false })
      continue
    }
    const code = randomUUID().replace(/-/g, '').slice(0, 8)
    const { error: insertError } = await run.sb.from('member_bp_links').insert({ profile_id: p.id, code })
    if (insertError) throw insertError
    members.push({ id: p.id, code, made: true })
  }
})

test.afterAll(async () => {
  await run.cleanup()
  const made = members.filter((m) => m.made).map((m) => m.id)
  if (made.length > 0) await run.sb.from('member_bp_links').delete().in('profile_id', made)
})

async function register(browser: Browser, baseURL: string | undefined, query: string, email: string, lang?: 'bg' | 'en') {
  const context = await browser.newContext({ baseURL, extraHTTPHeaders: { 'x-forwarded-for': run.ip() }, viewport: { width: 390, height: 844 } })
  if (lang !== undefined) await context.addCookies([{ name: 'tevd_lang', value: lang, url: baseURL! }])
  const page = await context.newPage()
  await page.goto(`/bp?series=${key}&lang=en${query}`)
  await page.locator('#ticket-name').fill('Lena Lead')
  await page.locator('#ticket-email').fill(email)
  await page.locator('form button[type=submit]').click()
  await expect(page.getByText(/You are registered|We sent|Регистрирани сте|Изпратихме/).first()).toBeVisible({ timeout: 30_000 })
  await context.close()
}

const lead = async (email: string) =>
  (await run.sb.from('leads').select('id, owner_profile_id, first_source').eq('email', email).single()).data

test('the first member link owns the lead and its Monday link is credited', async ({ browser, baseURL }) => {
  test.setTimeout(120_000)
  const email = run.email('bp-lead-a')
  await register(browser, baseURL, `&s=${members[0].code}`, email)
  expect(await lead(email)).toMatchObject({ owner_profile_id: members[0].id, first_source: 'member_link' })

  const { data: admission } = await run.sb.from('ticket_admissions')
    .select('share_link:event_share_links ( profile_id, share_method )').eq('event_id', eventId).eq('attendee_email', email).single()
  expect(admission?.share_link).toEqual({ profile_id: members[0].id, share_method: 'bp' })
})

test('coming back through another member keeps the first owner', async ({ browser, baseURL }) => {
  test.setTimeout(120_000)
  const email = run.email('bp-lead-a')
  await register(browser, baseURL, `&s=${members[1].code}`, email)
  await register(browser, baseURL, '', email)
  const l = await lead(email)
  expect(l?.owner_profile_id).toBe(members[0].id)
  const { data: invites } = await run.sb.from('lead_invites').select('profile_id').eq('lead_id', l!.id)
  expect(new Set((invites ?? []).map((i) => i.profile_id))).toEqual(new Set([members[0].id, members[1].id]))
})

test('plain /bp makes a direct lead with no owner', async ({ browser, baseURL }) => {
  test.setTimeout(120_000)
  const email = run.email('bp-lead-direct')
  await register(browser, baseURL, '', email)
  expect(await lead(email)).toMatchObject({ owner_profile_id: null, first_source: 'direct' })
})

// ── 2612-DEV-1028: the journey log ─────────────────────────────────────────
test('the journey log joins the anonymous steps to the lead and remembers the device', async ({ browser, baseURL }) => {
  test.setTimeout(120_000)
  const email = run.email('bp-journey')
  const context = await browser.newContext({ baseURL, extraHTTPHeaders: { 'x-forwarded-for': run.ip() }, viewport: { width: 390, height: 844 } })
  const page = await context.newPage()
  await page.goto(`/bp?series=${key}&lang=en&s=${members[0].code}`)
  await expect(page.getByTestId('bp-device-note')).toContainText('this device is remembered')
  await page.locator('#ticket-name').fill('Jo Journey')
  await page.locator('#ticket-email').fill(email)
  await page.locator('form button[type=submit]').click()
  await expect(page.getByText(/You are registered|We sent/).first()).toBeVisible({ timeout: 30_000 })

  const cookie = (await context.cookies()).find((c) => c.name === 'tevd_bp_device')
  expect(cookie?.httpOnly).toBe(true)
  expect(cookie?.expires ?? 0).toBeGreaterThan(Date.now() / 1000 + 300 * 24 * 3600)

  const l = await lead(email)
  await expect.poll(async () => {
    const { data } = await run.sb.from('bp_journey').select('step, result, device_id, link_profile_id').eq('lead_id', l!.id).order('at')
    return (data ?? []).map((r) => r.step)
  }, { timeout: 15_000 }).toEqual(expect.arrayContaining(['opened', 'form_started', 'submitted', 'result', 'zoom']))
  const { data: rows } = await run.sb.from('bp_journey').select('step, result, device_id, link_profile_id').eq('lead_id', l!.id)
  expect(rows?.find((r) => r.step === 'result')?.result).toBe('new')
  expect(rows?.find((r) => r.step === 'opened')?.link_profile_id).toBe(members[0].id)
  expect(new Set(rows?.map((r) => r.device_id))).toEqual(new Set([cookie!.value]))
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await context.close()
})

test('a refused registration is logged with its reason', async ({ browser, baseURL }) => {
  test.setTimeout(120_000)
  const ip = run.ip()
  const context = await browser.newContext({ baseURL, extraHTTPHeaders: { 'x-forwarded-for': ip }, viewport: { width: 390, height: 844 } })
  const page = await context.newPage()
  await page.goto(`/bp?series=${key}&lang=en`)
  for (let i = 0; i < 6; i++) {
    await page.locator('#ticket-name').fill('Ray Limit')
    await page.locator('#ticket-email').fill(run.email(`bp-limit-${i}`))
    await page.locator('form button[type=submit]').click()
    await expect(page.getByRole('alert').or(page.getByText(/You are registered|We sent/)).first()).toBeVisible({ timeout: 30_000 })
    if (i < 5) await page.goto(`/bp?series=${key}&lang=en`)
  }
  await expect.poll(async () => {
    const { data } = await run.sb.from('bp_journey').select('error_code').eq('event_id', eventId).eq('step', 'result').eq('result', 'refused')
    return (data ?? []).map((r) => r.error_code)
  }, { timeout: 15_000 }).toContain('rate_limited')
  await context.close()
})

test('the language the person registered in is remembered for their emails', async ({ browser, baseURL }) => {
  test.setTimeout(120_000)
  const email = run.email('bp-lang')
  const lang = async () => (await run.sb.from('email_languages').select('lang').eq('email', email).maybeSingle()).data?.lang
  await register(browser, baseURL, '', email, 'bg')
  expect(await lang()).toBe('bg')
  // A new browser starts in English without anyone choosing it: their emails stay Bulgarian.
  await register(browser, baseURL, '', email)
  expect(await lang()).toBe('bg')
  await register(browser, baseURL, '', email, 'en')
  expect(await lang()).toBe('en')
})
