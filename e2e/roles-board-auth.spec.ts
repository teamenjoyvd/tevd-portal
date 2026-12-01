import { test, expect, type Page } from '@playwright/test'
import { clerk } from '@clerk/testing/playwright'
import { gotoProtected } from './auth-helpers'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { randomUUID } from 'crypto'
import { clearEventTickets } from './ticket-fixtures'

/**
 * 2611-DEV-843, 2611-DEV-849, 2611-DEV-875 — the /roles board: open slots are
 * requestable from the page, filled ones show the holder, other members'
 * requests open in a popover, a member withdraws a request and gives up a role
 * from the board, and nothing overflows at 390px.
 *
 * Signs in as the seeded core member (/roles is core and up). The admin fixture
 * holds the filled slot, approved through the real RPC.
 */

const CORE_EMAIL = process.env.E2E_CLERK_CORE_EMAIL ?? 'e2e-core-tevd-portal@example.com'
const ADMIN_EMAIL = process.env.E2E_CLERK_ADMIN_EMAIL ?? 'e2e-admin-tevd-portal@example.com'
const RUN = randomUUID().slice(0, 8)
const TITLE_A = `E2E Roles Board A ${RUN}`
const TITLE_B = `E2E Roles Board B ${RUN}`
const TITLE_C = `E2E Roles Board C ${RUN}`

function svc(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (url === undefined || url === '' || key === undefined || key === '') return null
  return createClient(url, key)
}

let sb: SupabaseClient | null = null
let coreId: string | null = null
const eventIds: string[] = []
let boardUrl = '/roles'

// The 390px case writes a request that the desktop case then sees; one order.
test.describe.configure({ mode: 'serial' })

async function seedEvent(client: SupabaseClient, title: string, hoursAhead: number, roles: string[]) {
  const start = Date.now() + hoursAhead * 3600_000
  const { data, error } = await client
    .from('calendar_events')
    .insert({
      title,
      start_time: new Date(start).toISOString(),
      end_time: new Date(start + 3600_000).toISOString(),
      week_number: 1,
      // The slot-sync trigger materialises event_role_slots from this array.
      available_roles: roles,
    })
    .select('id, start_time')
    .single()
  if (error !== null || data === null) throw new Error(`seed ${title}: ${error?.message ?? 'no row'}`)
  eventIds.push(data.id)
  return data
}

test.beforeAll(async () => {
  sb = svc()
  if (sb === null) return
  const { data: profiles } = await sb.from('profiles').select('id, contact_email, role').in('contact_email', [CORE_EMAIL, ADMIN_EMAIL])
  const core = profiles?.find((p) => p.contact_email === CORE_EMAIL && p.role === 'core')
  const admin = profiles?.find((p) => p.contact_email === ADMIN_EMAIL)
  if (!core || !admin) return
  coreId = core.id

  // +6h and +7h: outside the 60-minute cutoff, and in the same quarter.
  const a = await seedEvent(sb, TITLE_A, 6, ['HOST', 'SPEAKER'])
  const b = await seedEvent(sb, TITLE_B, 7, ['PRODUCTS'])
  const c = await seedEvent(sb, TITLE_C, 8, ['HOST'])

  const request = async (eventId: string, profileId: string, label: string, approve: boolean) => {
    const { data: req, error } = await sb!
      .from('event_role_requests')
      .insert({ event_id: eventId, profile_id: profileId, role_label: label, status: 'pending' })
      .select('id')
      .single()
    if (error !== null || req === null) throw new Error(`seed request: ${error?.message ?? 'no row'}`)
    if (!approve) return
    const { error: approveError } = await sb!.rpc('approve_event_role_request', { p_request_id: req.id })
    if (approveError !== null) throw new Error(`approve: ${approveError.message}`)
  }
  await request(a.id, admin.id, 'SPEAKER', true) // A: the admin holds Speaker
  await request(b.id, admin.id, 'PRODUCTS', false) // B: the admin has asked for Products
  await request(c.id, core.id, 'HOST', true) // C: the core member holds Host

  const d = new Date(a.start_time)
  boardUrl = `/roles?year=${d.getUTCFullYear()}&quarter=${Math.floor(d.getUTCMonth() / 3) + 1}`
})

test.afterAll(async () => {
  if (sb === null || eventIds.length === 0) return
  await sb.from('event_role_requests').delete().in('event_id', eventIds)
  // Approval admits the holder (2612-DEV-926): its ticket rows pin the event.
  await clearEventTickets(sb, eventIds)
  await sb.from('calendar_events').delete().in('id', eventIds)
})

function row(page: Page, title: string) {
  return page.getByTestId('role-event').filter({ hasText: title })
}

async function openBoard(page: Page) {
  test.skip(sb === null || coreId === null || eventIds.length === 0, 'no service key or no core fixture — run: npm run e2e:seed-clerk')
  await page.goto('/')
  await clerk.signIn({ page, emailAddress: CORE_EMAIL })
  // gotoProtected compares the pathname only, so it takes /roles; the quarter's
  // query goes on the second navigation, once the session is known good.
  await gotoProtected(page, '/roles')
  await page.goto(boardUrl)
  await expect(row(page, TITLE_A)).toBeVisible({ timeout: 15_000 })
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
  test.describe(`roles board @auth ${viewport.width}px`, () => {
    test.use({ viewport })

    test('shows holders and open slots; a core member requests one from the page', async ({ page }, testInfo) => {
      await openBoard(page)

      // The view switch is the shared Tabs control.
      await expect(page.getByRole('tab', { name: 'Schedule' })).toHaveAttribute('aria-selected', 'true')

      const a = row(page, TITLE_A)
      await expect(a).toContainText('E2E Admin')
      // The open cell is the request control, named for its role.
      const b = row(page, TITLE_B)
      await expect(b.getByRole('button', { name: 'Request Products', exact: true })).toHaveText('Request')
      // Another member's request: a count inside the cell, names in a popover.
      await b.getByRole('button', { name: '1 other member asked for Products. Show who' }).click()
      await expect(page.getByRole('dialog')).toContainText('E2E Admin')
      await page.keyboard.press('Escape')

      // Nothing runs off the side of the page.
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect(overflow).toBeLessThanOrEqual(0)
      const shot = testInfo.outputPath(`roles-${viewport.width}.png`)
      await page.screenshot({ path: shot, fullPage: true })
      await testInfo.attach(`roles-${viewport.width}`, { path: shot, contentType: 'image/png' })
      // The same board in the dark theme, for review: the slot tokens have dark values of their own.
      await page.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
      const dark = testInfo.outputPath(`roles-${viewport.width}-dark.png`)
      await page.screenshot({ path: dark, fullPage: true, animations: 'disabled' })
      await testInfo.attach(`roles-${viewport.width}-dark`, { path: dark, contentType: 'image/png' })
      await page.evaluate(() => { document.documentElement.removeAttribute('data-theme') })

      // Only the first viewport writes; the second would find the request made.
      if (viewport.width !== 390) return

      const posted = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().includes(`/api/events/${eventIds[0]}/request-role`))
      await a.getByRole('button', { name: 'Request Host', exact: true }).click()
      expect((await posted).status()).toBe(201) // a new request row: 201 Created
      await expect(a.getByText('Requested', { exact: true })).toBeVisible({ timeout: 15_000 })
      const { data } = await sb!.from('event_role_requests').select('status, role_label').eq('event_id', eventIds[0]).eq('profile_id', coreId!).single()
      expect(data).toEqual({ status: 'pending', role_label: 'HOST' })

      // "Mine" keeps the events with the viewer's request or role and drops the other.
      await page.getByRole('radio', { name: 'Mine' }).click()
      await expect(row(page, TITLE_A)).toBeVisible()
      await expect(row(page, TITLE_B)).toHaveCount(0)
      await page.getByRole('radio', { name: 'All events' }).click()

      // 2611-DEV-875: withdraw the request from its pill.
      await a.getByRole('button', { name: 'Your request for Host: options' }).click()
      const withdrawn = page.waitForResponse((r) => r.request().method() === 'DELETE' && r.url().includes(`/api/events/${eventIds[0]}/request-role`))
      await page.getByRole('button', { name: 'Withdraw request' }).click()
      expect((await withdrawn).status()).toBe(200)
      await expect(a.getByRole('button', { name: 'Request Host', exact: true })).toBeVisible({ timeout: 15_000 })
      const { data: afterWithdraw } = await sb!.from('event_role_requests').select('status').eq('event_id', eventIds[0]).eq('profile_id', coreId!).single()
      expect(afterWithdraw).toEqual({ status: 'cancelled' })

      // Give up a held role, confirmed in an alert dialog.
      const c = row(page, TITLE_C)
      await c.getByRole('button', { name: 'You hold Host: options' }).click()
      await page.getByRole('button', { name: 'Give up role' }).click()
      const gaveUp = page.waitForResponse((r) => r.request().method() === 'DELETE' && r.url().includes(`/api/events/${eventIds[2]}/request-role`))
      await page.getByRole('alertdialog').getByRole('button', { name: 'Give up', exact: true }).click()
      expect((await gaveUp).status()).toBe(200)
      await expect(c.getByRole('button', { name: 'Request Host', exact: true })).toBeVisible({ timeout: 15_000 })
      const { data: afterGiveUp } = await sb!.from('event_role_requests').select('status').eq('event_id', eventIds[2]).eq('profile_id', coreId!).single()
      expect(afterGiveUp).toEqual({ status: 'cancelled' })

      await page.getByRole('tab', { name: 'History' }).click()
      await expect(page).toHaveURL(/tab=history/)
    })
  })
}
