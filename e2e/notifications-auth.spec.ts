import { test, expect, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { randomUUID } from 'crypto'
import { signInAndGoto } from './auth-helpers'

/**
 * 2611-DEV-881 — the member notifications page and preferences.
 *
 * Guards what the refactor fixed: every notification_type renders with a
 * translated label (five of eleven used to show the raw enum name), the page
 * fits 390px, the row menu marks read, and a category switched off in the
 * preferences sheet stops that category's in-app rows at the database
 * (trg_member_notifications_respect_preferences, migration 20261130000100).
 *
 * Runs under the 'authenticated' project: needs the seeded Clerk test member
 * (scripts/seed-clerk-test-users.js) and the DEV Supabase project. Rows are
 * tagged with a run id and searched for, so other data on the shared DEV
 * database does not disturb the assertions.
 */

const MEMBER_EMAIL = process.env.E2E_CLERK_MEMBER_EMAIL ?? 'e2e-member-tevd-portal@example.com'
const RUN = `e2e-notif-${randomUUID().slice(0, 8)}`

const TYPES: { type: string; label: string }[] = [
  { type: 'role_request', label: 'Request' },
  { type: 'trip_request', label: 'Trip request' },
  { type: 'trip_created', label: 'New trip' },
  { type: 'event_fetched', label: 'New event' },
  { type: 'doc_expiry', label: 'Document expiry' },
  { type: 'los_digest', label: 'LOS digest' },
  { type: 'trip_message', label: 'Trip message' },
  { type: 'trip_attachment', label: 'Trip file' },
  { type: 'spouse_link_request', label: 'Spouse link' },
  { type: 'ticket_alert', label: 'Ticket alert' },
  { type: 'event_cancelled', label: 'Event cancelled' },
]

// The write target is guarded globally by e2e/global-setup.ts
// (assertSafeSupabaseTarget): localhost or the hosted DEV project only.
function svc(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return null
  return createClient(url, key)
}

let sb: SupabaseClient | null = null
let profileId: string | null = null

test.use({ viewport: { width: 390, height: 844 } })
test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  sb = svc()
  if (!sb) return
  const { data: profile } = await sb.from('profiles').select('id').eq('contact_email', MEMBER_EMAIL).maybeSingle()
  if (!profile) return
  profileId = profile.id

  // A clean slate for the gate: no preferences row means everything on.
  await sb.from('notification_preferences').delete().eq('profile_id', profileId)

  const now = Date.now()
  const { error } = await sb.from('member_notifications').insert(
    TYPES.map((t, i) => ({
      profile_id: profileId,
      type: t.type,
      title: `${RUN} ${t.type}`,
      message: `Seeded by notifications-auth.spec.ts (${t.label})`,
      action_url: null,
      // One second apart, newest first in the same order as TYPES.
      created_at: new Date(now - i * 1000).toISOString(),
    })),
  )
  if (error) throw new Error(`seeding notifications failed: ${error.message}`)
})

test.afterAll(async () => {
  if (!sb || !profileId) return
  await sb.from('member_notifications').delete().eq('profile_id', profileId).like('title', `${RUN}%`)
  await sb.from('notification_preferences').delete().eq('profile_id', profileId)
})

async function openFiltered(page: Page) {
  await signInAndGoto(page, MEMBER_EMAIL, '/notifications')
  // The search is debounced and filtered on the server: wait for that response,
  // or a later filter click races the search landing.
  const searched = page.waitForResponse(r => r.url().includes('/api/notifications?') && r.url().includes(`q=${RUN}`))
  await page.getByRole('searchbox', { name: 'Search notifications…' }).fill(RUN)
  await searched
  await expect(page.getByRole('listitem').filter({ hasText: RUN })).toHaveCount(TYPES.length, { timeout: 15_000 })
}

test('every notification type renders a translated label at 390px', async ({ page }, testInfo) => {
  test.skip(!sb || !profileId, 'needs the seeded Clerk member and DEV service credentials')
  await openFiltered(page)

  for (const { type, label } of TYPES) {
    const row = page.getByRole('listitem').filter({ hasText: `${RUN} ${type}` })
    await expect(row.getByText(label, { exact: true })).toBeVisible()
  }
  // No raw enum names leaking as labels (titles carry them, so look at badges only).
  await expect(page.locator('li span.rounded-control', { hasText: /_/ })).toHaveCount(0)

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow, 'page must not scroll sideways at 390px').toBeLessThanOrEqual(0)

  await testInfo.attach('notifications-390', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' })
})

test('category filter and the row menu', async ({ page }) => {
  test.skip(!sb || !profileId, 'needs the seeded Clerk member and DEV service credentials')
  await openFiltered(page)

  await page.getByRole('group', { name: 'Filter by type' }).getByRole('button', { name: 'Tickets' }).click()
  const rows = page.getByRole('listitem').filter({ hasText: RUN })
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText(`${RUN} ticket_alert`)

  await rows.first().getByRole('button', { name: 'Notification actions' }).click()
  await page.getByRole('menuitem', { name: 'Mark as read' }).click()

  await expect.poll(async () => {
    const { data } = await sb!.from('member_notifications').select('is_read').eq('profile_id', profileId!).eq('title', `${RUN} ticket_alert`).single()
    return data?.is_read
  }).toBe(true)
})

test('switching a category off in settings stops its in-app rows', async ({ page }, testInfo) => {
  test.skip(!sb || !profileId, 'needs the seeded Clerk member and DEV service credentials')
  // Own its starting state, so a retry or --repeat-each starts with everything on.
  await sb!.from('notification_preferences').delete().eq('profile_id', profileId!)
  const tag = `${RUN}-${randomUUID().slice(0, 4)}`
  await signInAndGoto(page, MEMBER_EMAIL, '/notifications')

  await page.getByRole('button', { name: 'Notification settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Notification settings' })
  const tripsInApp = dialog.getByRole('switch', { name: 'Trips: App' })
  await expect(tripsInApp).toBeChecked()
  await tripsInApp.click()
  await expect(tripsInApp).not.toBeChecked()

  await expect.poll(async () => {
    const { data } = await sb!.from('notification_preferences').select('preferences').eq('profile_id', profileId!).maybeSingle()
    return (data?.preferences as { in_app?: Record<string, boolean> } | undefined)?.in_app?.trip_message
  }).toBe(false)

  await testInfo.attach('preferences-390', { body: await page.screenshot(), contentType: 'image/png' })

  // The database drops a row of a switched-off type, and keeps any other.
  await sb!.from('member_notifications').insert([
    { profile_id: profileId, type: 'trip_message', title: `${tag} gated`, message: 'should be dropped' },
    { profile_id: profileId, type: 'event_fetched', title: `${tag} kept`, message: 'should arrive' },
  ])
  const { data: landed } = await sb!.from('member_notifications').select('title').eq('profile_id', profileId!).in('title', [`${tag} gated`, `${tag} kept`])
  expect((landed ?? []).map(r => r.title)).toEqual([`${tag} kept`])
})
