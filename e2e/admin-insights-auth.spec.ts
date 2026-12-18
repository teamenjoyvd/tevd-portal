import { test, expect } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { randomUUID } from 'crypto'
import { signInAndGoto } from './auth-helpers'
import { clearEventTickets, seedFreePlace } from './ticket-fixtures'
import { isSafeSupabaseTarget } from '../scripts/lib/safe-supabase-target'

/**
 * What the admin learns from an event, at 390px: the hub's invite funnel
 * (2612-DEV-938), its CSV export (2612-DEV-939) and /admin/stats
 * (2612-DEV-940). One finished in-person event: a link opened by three
 * visitors, two places through it (one checked in, one never came), one place
 * without a link.
 */
const ADMIN_EMAIL = process.env.E2E_CLERK_ADMIN_EMAIL ?? 'e2e-admin-tevd-portal@example.com'
const RUN = randomUUID().slice(0, 8)
const TITLE = `E2E Insights ${RUN}`
const CAME = `Came ${RUN}`
const MISSED = `Missed ${RUN}`
const DIRECT = `Direct ${RUN}`

test.use({ viewport: { width: 390, height: 844 } })

let sb: SupabaseClient | null = null
let eventId = ''

async function must<T>(p: PromiseLike<{ data: T; error: { message: string } | null }>, what: string): Promise<T> {
  const { data, error } = await p
  if (error) throw new Error(`${what}: ${error.message}`)
  return data
}

test.beforeAll(async () => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? ''
  if (url === '' || key === '') return
  if (!isSafeSupabaseTarget(url)) throw new Error('admin-insights-auth needs local or DEV Supabase')
  sb = createClient(url, key)

  // Places can only be taken before the event, so it starts tomorrow and is
  // moved into the past once they are seeded.
  const end = Date.now() - 3_600_000
  const ev = await must(sb.from('calendar_events').insert({
    title: TITLE, start_time: new Date(Date.now() + 86_400_000).toISOString(), end_time: new Date(Date.now() + 90_000_000).toISOString(),
    week_number: 1, source: 'portal',
  }).select('id').single(), 'seed event')
  eventId = (ev as { id: string }).id

  const owner = await must(sb.from('profiles').select('id').eq('role', 'member').limit(1).single(), 'a sharer')
  const ownerId = (owner as { id: string }).id
  const link = await must(sb.from('event_share_links').insert({
    event_id: eventId, profile_id: ownerId, token: `e2e-insights-${RUN}`, share_method: 'clipboard',
  }).select('id').single(), 'seed link')
  const linkId = (link as { id: string }).id
  const today = new Date().toISOString().slice(0, 10)
  await must(sb.from('share_link_visits').insert(['g1', 'g2', 'g3'].map((h) => ({
    link_id: linkId, visit_day: today, visitor_hash: `${h}-${RUN}`, owner_id: ownerId, opens: 1,
  }))), 'seed visits')

  const mail = (n: string) => `e2e-insights-${n.split(' ')[0].toLowerCase()}-${RUN}@example.com`
  const came = await seedFreePlace(sb, { eventId, name: CAME, email: mail(CAME), mode: 'in_person', shareLinkId: linkId })
  await seedFreePlace(sb, { eventId, name: MISSED, email: mail(MISSED), mode: 'in_person', shareLinkId: linkId })
  await seedFreePlace(sb, { eventId, name: DIRECT, email: mail(DIRECT), mode: 'in_person' })
  await must(sb.from('calendar_events').update({ start_time: new Date(end - 3_600_000).toISOString(), end_time: new Date(end).toISOString() }).eq('id', eventId), 'move to the past')
  await must(sb.from('ticket_admissions').update({ checked_in_at: new Date(end - 3_000_000).toISOString() }).eq('id', came.admissionId), 'check in')
})

test.afterAll(async () => {
  if (!sb || eventId === '') return
  await clearEventTickets(sb, [eventId])
  await sb.from('event_share_links').delete().eq('event_id', eventId)
  await sb.from('calendar_events').delete().eq('id', eventId)
})

const noOverflow = async (page: import('@playwright/test').Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)

test.describe('admin insights @auth', () => {
  test('the hub shows the invite funnel from visitors to participated', async ({ page }) => {
    test.skip(sb === null, 'no SUPABASE_SERVICE_ROLE_KEY')
    await signInAndGoto(page, ADMIN_EMAIL, `/admin/calendar/${eventId}`)
    const funnel = page.getByTestId('hub-funnel')
    await expect(funnel).toBeVisible({ timeout: 15_000 })
    // Only the two who came through the link count, led by its three visitors.
    await expect(funnel.getByTestId('funnel-opened')).toContainText('3')
    await expect(funnel.getByTestId('funnel-registered')).toContainText('2')
    await expect(funnel.getByTestId('funnel-registered')).toContainText('67%')
    await expect(funnel.getByTestId('funnel-participated')).toContainText('1')
    await expect(funnel.getByTestId('funnel-participated')).toContainText('100%')
    // 2612-DEV-1076: Overview carries the event's row of the statistics too.
    await expect(page.getByTestId('hub-numbers')).toContainText('Registered')
    await noOverflow(page)
  })

  test('the hub exports people and invite links as CSV', async ({ page }) => {
    test.skip(sb === null, 'no SUPABASE_SERVICE_ROLE_KEY')
    await signInAndGoto(page, ADMIN_EMAIL, `/admin/calendar/${eventId}`)
    await page.getByRole('tab', { name: 'People' }).click() // 2612-DEV-1076: the list and exports are on People
    const exportRow = page.getByTestId('hub-export')
    await expect(exportRow).toBeVisible({ timeout: 15_000 })
    await expect(exportRow.getByRole('link')).toHaveCount(2) // no Zoom: no unmatched sheet
    const people = await page.request.get(await exportRow.getByRole('link').first().getAttribute('href') ?? '')
    expect(people.headers()['content-disposition']).toContain('-people.csv')
    const text = await people.text()
    expect(text.charCodeAt(0)).toBe(0xfeff)
    for (const name of [CAME, MISSED, DIRECT]) expect(text).toContain(`"${name}"`)
    const sharers = await (await page.request.get(await exportRow.getByRole('link').nth(1).getAttribute('href') ?? '')).text()
    // Not revoked; 3 opens by 3 visitors; 2 registered (67%); 1 in the meeting; 1 participated (50% of registered).
    expect(sharers).toMatch(/;"no";3;3;2;"67%";1;1;"50%"\r\n$/)
  })

  test('/admin/stats counts the event, its no-show and its sharer', async ({ page }) => {
    test.skip(sb === null, 'no SUPABASE_SERVICE_ROLE_KEY')
    await signInAndGoto(page, ADMIN_EMAIL, '/admin/stats')
    const card = page.getByTestId('stats-cards').locator('div.rounded-container').filter({ hasText: TITLE })
    await expect(card).toBeVisible({ timeout: 15_000 })
    // Registered 3, participated 1 of 3, no-shows 2 of 3.
    await expect(card).toContainText('Registered3')
    await expect(card).toContainText('1 · 33%')
    await expect(card).toContainText('2 · 67%')
    await noOverflow(page)
    await page.getByRole('button', { name: 'Sharers' }).click()
    await expect(page.getByTestId('stats-sharers')).toBeVisible()
    const csv = await (await page.request.get(await page.getByTestId('stats-csv').getAttribute('href') ?? '')).text()
    expect(csv.split('\r\n')[0]).toContain('"Sharer"')
  })
})
