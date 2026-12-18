import { test, expect } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { randomUUID } from 'crypto'
import { signInAndGoto } from './auth-helpers'
import { clearEventTickets } from './ticket-fixtures'
import { isSafeSupabaseTarget } from '../scripts/lib/safe-supabase-target'

/**
 * 2612-DEV-936: people Zoom's report lists that no registration matched are
 * shown on the event hub, where an admin attaches, counts or ignores each.
 * Seeded directly: the event is settled already, so no job calls Zoom for it.
 */
const ADMIN_EMAIL = process.env.E2E_CLERK_ADMIN_EMAIL ?? 'e2e-admin-tevd-portal@example.com'
const RUN = randomUUID().slice(0, 8)
const PERSON = `Unmatched Person ${RUN}`

test.use({ viewport: { width: 390, height: 844 } })

let sb: SupabaseClient | null = null
let eventId = ''
let admissionId = ''

async function must<T>(p: PromiseLike<{ data: T; error: { message: string } | null }>, what: string): Promise<T> {
  const { data, error } = await p
  if (error) throw new Error(`${what}: ${error.message}`)
  return data
}

test.beforeAll(async () => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? ''
  if (url === '' || key === '') return
  if (!isSafeSupabaseTarget(url)) throw new Error('admin-unmatched-auth needs local or DEV Supabase')
  sb = createClient(url, key)

  const end = Date.now() - 3_600_000
  const ev = await must(sb.from('calendar_events').insert({
    title: `E2E Unmatched ${RUN}`,
    start_time: new Date(end - 3_600_000).toISOString(),
    end_time: new Date(end).toISOString(),
    week_number: 1,
    source: 'portal',
    zoom_event_ref: '900000000' + String(Math.floor(Math.random() * 900) + 100),
    participation_settled_at: new Date().toISOString(),
  }).select('id').single(), 'seed event')
  eventId = (ev as { id: string }).id

  const product = await must(sb.from('ticket_products').insert({ kind: 'free_registration', event_id: eventId, price_cents: 0, entries: 1 }).select('id').single(), 'seed product')
  const pass = await must(sb.from('ticket_passes').insert({
    product_id: (product as { id: string }).id, holder_name: PERSON, holder_email: `e2e-unmatched-${RUN}@example.com`, entries_total: 1,
    expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(), unlock_code: randomUUID(), qr_token: randomUUID(), status: 'active',
  }).select('id').single(), 'seed pass')
  const adm = await must(sb.from('ticket_admissions').insert({
    pass_id: (pass as { id: string }).id, event_id: eventId, attendee_name: PERSON, attendee_email: `e2e-unmatched-${RUN}@example.com`,
    mode: 'online', status: 'active', admitted_via: 'registration', participated_minutes: 5, participation_source: 'report',
  }).select('id').single(), 'seed admission')
  admissionId = (adm as { id: string }).id

  await must(sb.from('zoom_unmatched_participants').insert([
    { event_id: eventId, person_key: `email:work-${RUN}@example.com`, name: `At Work ${RUN}`, email: `work-${RUN}@example.com`, minutes: 40 },
    { event_id: eventId, person_key: `name:friend ${RUN}`, name: `Friend ${RUN}`, minutes: 30 },
    { event_id: eventId, person_key: `name:host ${RUN}`, name: `Host ${RUN}`, minutes: 60 },
  ]), 'seed unmatched')
})

test.afterAll(async () => {
  if (!sb || eventId === '') return
  await sb.from('zoom_unmatched_participants').delete().eq('event_id', eventId)
  await clearEventTickets(sb, [eventId])
  await sb.from('calendar_events').delete().eq('id', eventId)
})

test.describe('unmatched Zoom participants @auth', () => {
  test('the hub lists them and each is attached, counted or ignored once', async ({ page }) => {
    test.skip(sb === null, 'no SUPABASE_SERVICE_ROLE_KEY')
    await signInAndGoto(page, ADMIN_EMAIL, `/admin/calendar/${eventId}`)
    await page.getByRole('tab', { name: 'People' }).click() // 2612-DEV-1076: unmatched participants sit under People
    await expect(page.getByRole('heading', { name: 'In Zoom, not matched' })).toBeVisible({ timeout: 15_000 })
    const row = (name: string) => page.getByTestId('unmatched-row').filter({ hasText: name })

    // Attach: choose the person, then Attach.
    const work = row(`At Work ${RUN}`)
    await expect(work).toContainText('40 min')
    await work.getByRole('combobox', { name: 'Attach to…' }).click()
    await page.getByRole('option', { name: PERSON }).click()
    await work.getByRole('button', { name: 'Attach' }).click()
    await expect(work).toContainText('Attached')
    await expect(work.getByRole('button')).toHaveCount(0)
    await expect.poll(async () => (await sb!.from('ticket_admissions').select('participated_minutes').eq('id', admissionId).single()).data?.participated_minutes).toBe(45)

    await row(`Friend ${RUN}`).getByRole('button', { name: 'Walk-in' }).click()
    await expect(row(`Friend ${RUN}`)).toContainText('Walk-in')
    await row(`Host ${RUN}`).getByRole('button', { name: 'Ignore' }).click()
    await expect(row(`Host ${RUN}`)).toContainText('Ignored')

    const statuses = await sb!.from('zoom_unmatched_participants').select('name, status').eq('event_id', eventId).order('name')
    expect(statuses.data).toEqual([
      { name: `At Work ${RUN}`, status: 'attached' },
      { name: `Friend ${RUN}`, status: 'walk_in' },
      { name: `Host ${RUN}`, status: 'ignored' },
    ])

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow, 'no horizontal overflow at 390px').toBeLessThanOrEqual(0)
    await page.screenshot({ path: 'test-results/admin-unmatched-390.png', fullPage: true })
  })
})
