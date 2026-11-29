import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { randomUUID } from 'crypto'
import { signInAndGoto } from './auth-helpers'
import { isSafeSupabaseTarget } from '../scripts/lib/safe-supabase-target'

/**
 * 2611-DEV-827: the admin calendar's one cancel action, at 390px. The dialog
 * says what will happen before it does: an event nobody is signed up for is
 * deleted; one with a guest is cancelled, stays listed as cancelled, and can
 * be restored. Notices are the finalisation job's, tested in
 * lib/server/event-cancellations.test.ts.
 */
const ADMIN_EMAIL = process.env.E2E_CLERK_ADMIN_EMAIL ?? 'e2e-admin-tevd-portal@example.com'
const RUN = randomUUID().slice(0, 8)

test.use({ viewport: { width: 390, height: 844 } })

let sb: SupabaseClient | null = null
const created: string[] = []

test.beforeAll(() => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? ''
  if (url === '' || key === '') return
  if (!isSafeSupabaseTarget(url)) throw new Error('admin-cancel-event-auth needs local or DEV Supabase')
  sb = createClient(url, key)
})

test.afterAll(async () => {
  if (!sb || created.length === 0) return
  await sb.from('guest_registrations').delete().in('event_id', created)
  await sb.from('calendar_events').delete().in('id', created)
})

async function seedEvent(title: string): Promise<string> {
  const now = Date.now()
  const { data, error } = await sb!
    .from('calendar_events')
    .insert({
      title,
      start_time: new Date(now + 2 * 86_400_000).toISOString(),
      end_time: new Date(now + 2 * 86_400_000 + 3_600_000).toISOString(),
      week_number: 1,
      source: 'portal',
      allow_guest_registration: true,
    })
    .select('id')
    .single()
  if (error || !data) throw new Error(`seed event: ${error?.message ?? 'no row'}`)
  created.push(data.id)
  return data.id
}

/** Opens the delete dialog for `title`, found through the admin calendar's search. */
async function openDelete(page: Page, title: string) {
  await signInAndGoto(page, ADMIN_EMAIL, '/admin/calendar')
  await page.getByPlaceholder('Search events…').fill(title)
  const row = page.locator('div', { has: page.getByText(title, { exact: true }) }).filter({ has: page.getByRole('button', { name: 'Delete' }) }).last()
  await expect(row).toBeVisible({ timeout: 15_000 })
  await row.getByRole('button', { name: 'Delete' }).click()
  return page.getByRole('alertdialog')
}

test.describe('admin cancel event @auth', () => {
  test('an event nobody is signed up for is deleted', async ({ page }) => {
    test.skip(sb === null, 'no SUPABASE_SERVICE_ROLE_KEY')
    const title = `E2E Empty ${RUN}`
    const id = await seedEvent(title)

    const dialog = await openDelete(page, title)
    await expect(dialog).toContainText('Nobody is signed up, so this event will be deleted.')
    await dialog.getByRole('button', { name: 'Delete' }).click()
    await expect(dialog).toBeHidden()

    await expect.poll(async () => (await sb!.from('calendar_events').select('id').eq('id', id).maybeSingle()).data).toBeNull()
  })

  test('an event with a guest is cancelled, listed as cancelled, and can be restored', async ({ page }) => {
    test.skip(sb === null, 'no SUPABASE_SERVICE_ROLE_KEY')
    const title = `E2E Guest ${RUN}`
    const id = await seedEvent(title)
    const guest = await sb!.from('guest_registrations').insert({
      event_id: id,
      name: 'E2E Guest',
      email: `e2e-cancel-${RUN}@example.com`,
      token: randomUUID(),
      expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      status: 'confirmed',
    })
    if (guest.error) throw new Error(`seed guest: ${guest.error.message}`)

    const dialog = await openDelete(page, title)
    await expect(dialog).toContainText('this event will be cancelled, not deleted. 1 attendee(s), 0 role holder(s) and 0 ticket holder(s) will be told.')
    await dialog.getByRole('button', { name: 'Cancel event' }).click()
    await expect(dialog).toBeHidden()

    const event = async () => (await sb!.from('calendar_events').select('cancelled_at, cancelled_source').eq('id', id).single()).data
    await expect.poll(async () => (await event())?.cancelled_source).toBe('admin')
    // A guest is never deleted along with the event.
    expect((await sb!.from('guest_registrations').select('id').eq('event_id', id)).data).toHaveLength(1)

    await expect(page.getByText('Cancelled', { exact: true }).first()).toBeVisible()
    await page.getByRole('button', { name: 'Restore' }).click()
    await expect.poll(async () => (await event())?.cancelled_at ?? null).toBeNull()
    await expect(page.getByRole('button', { name: 'Restore' })).toHaveCount(0)

    const width = await page.evaluate(() => document.documentElement.scrollWidth)
    expect(width, 'no horizontal overflow at 390px').toBeLessThanOrEqual(390)
  })

  test('Needs attention lists an event restored after its notices until it is marked handled (2611-DEV-829)', async ({ page }) => {
    test.skip(sb === null, 'no SUPABASE_SERVICE_ROLE_KEY')
    const title = `E2E Restored ${RUN}`
    const id = await seedEvent(title)
    // As restore_event leaves it after finalisation: live again, notices sent.
    const { error } = await sb!.from('calendar_events').update({ cancel_finalised_at: new Date().toISOString() }).eq('id', id)
    if (error) throw new Error(`seed restored: ${error.message}`)

    await signInAndGoto(page, ADMIN_EMAIL, '/admin/calendar')
    const section = page.getByRole('region', { name: 'Needs attention' })
    const item = section.locator('div', { has: page.getByText(title, { exact: true }) }).filter({ has: page.getByRole('button', { name: 'Mark handled' }) }).last()
    await expect(item).toBeVisible({ timeout: 15_000 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal overflow at 390px').toBeLessThanOrEqual(390)

    await item.getByRole('button', { name: 'Mark handled' }).click()
    await expect(section.getByText(title, { exact: true })).toHaveCount(0)
    await expect.poll(async () => (await sb!.from('calendar_events').select('cancel_finalised_at').eq('id', id).single()).data?.cancel_finalised_at ?? null).toBeNull()
  })
})
