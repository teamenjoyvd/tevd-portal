import { test, expect } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { signInAndGoto } from './auth-helpers'
import { isSafeSupabaseTarget } from '../scripts/lib/safe-supabase-target'

/**
 * 2612-DEV-917: a Zoom webinar nobody has linked shows under Needs attention,
 * at 390px, with Import and Ignore; a webinar Zoom's settings keep out shows the
 * setting to change. Ignore is remembered. The rows are seeded as discovery
 * would write them; discovery itself is unit-tested with a mocked Zoom.
 */
const ADMIN_EMAIL = process.env.E2E_CLERK_ADMIN_EMAIL ?? 'e2e-admin-tevd-portal@example.com'
// Ids no real webinar has (Zoom ids are 9 to 12 digits); unique per run.
const RUN = String(Date.now()).slice(-8)
const NEW_ID = `9${RUN}1`
const REFUSED_ID = `9${RUN}2`
const NO_TIMES_ID = `9${RUN}3`

test.use({ viewport: { width: 390, height: 844 } })

let sb: SupabaseClient | null = null

test.beforeAll(() => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? ''
  if (url === '' || key === '') return
  if (!isSafeSupabaseTarget(url)) throw new Error('admin-zoom-discovery-auth needs local or DEV Supabase')
  sb = createClient(url, key)
})

test.afterAll(async () => {
  if (!sb) return
  await sb.from('zoom_webinar_discoveries').delete().in('webinar_id', [NEW_ID, REFUSED_ID, NO_TIMES_ID])
})

test.describe('admin Zoom discovery @auth', () => {
  test('a new webinar can be ignored; import fixes Zoom settings it can, and names the one it cannot', async ({ page }) => {
    test.skip(sb === null, 'no SUPABASE_SERVICE_ROLE_KEY')
    const start = new Date(Date.now() + 3 * 86_400_000).toISOString()
    const { error } = await sb!.from('zoom_webinar_discoveries').insert([
      { webinar_id: NEW_ID, topic: `E2E New webinar ${RUN}`, webinar_type: 9, start_time: start, status: 'new' },
      { webinar_id: REFUSED_ID, topic: `E2E Auto approve ${RUN}`, webinar_type: 5, start_time: start, status: 'refused', reason: 'approval' },
      { webinar_id: NO_TIMES_ID, topic: `E2E No fixed time ${RUN}`, webinar_type: 6, start_time: null, status: 'refused', reason: 'type' },
    ])
    if (error) throw new Error(`seed discoveries: ${error.message}`)

    await signInAndGoto(page, ADMIN_EMAIL, '/admin/calendar')
    const section = page.getByRole('region', { name: 'Needs attention' })
    const fresh = section.getByTestId('attention-zoom').filter({ hasText: `E2E New webinar ${RUN}` })
    const refused = section.getByTestId('attention-zoom').filter({ hasText: `E2E Auto approve ${RUN}` })
    await expect(fresh).toBeVisible({ timeout: 15_000 })
    await expect(fresh.getByRole('button', { name: 'Import' })).toBeVisible()
    // 2612-DEV-976: importing sets manual approval in Zoom, so it is offered.
    await expect(refused).toContainText('Importing switches Zoom to registration with manual approval')
    await expect(refused.getByRole('button', { name: 'Import' })).toBeVisible()
    // No setting gives a webinar fixed times: no Import, and what to change in Zoom.
    const noTimes = section.getByTestId('attention-zoom').filter({ hasText: `E2E No fixed time ${RUN}` })
    await expect(noTimes).toContainText('give the recurrence fixed times')
    await expect(noTimes.getByRole('button', { name: 'Import' })).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal overflow at 390px').toBeLessThanOrEqual(390)

    await fresh.getByRole('button', { name: 'Ignore' }).click()
    await expect(fresh).toHaveCount(0)
    await expect
      .poll(async () => (await sb!.from('zoom_webinar_discoveries').select('status').eq('webinar_id', NEW_ID).single()).data?.status)
      .toBe('ignored')
  })
})
