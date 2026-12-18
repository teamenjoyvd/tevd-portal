import { test, expect } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { randomUUID } from 'crypto'
import { signInAndGoto } from './auth-helpers'
import { isSafeSupabaseTarget } from '../scripts/lib/safe-supabase-target'

/**
 * 2612-DEV-928: the reminder lists show who the email goes to, taken from the
 * queue row itself. The seeded reminder has no guest_registrations row behind
 * it, like every reminder for a ticket admission, so before this change both
 * lists showed "—" for it.
 */
const ADMIN_EMAIL = process.env.E2E_CLERK_ADMIN_EMAIL ?? 'e2e-admin-tevd-portal@example.com'
const RUN = randomUUID().slice(0, 8)
const NAME = `Reminder Guest ${RUN}`
const EMAIL = `e2e-reminder-${RUN}@example.com`

test.use({ viewport: { width: 390, height: 844 } })

let sb: SupabaseClient | null = null
let eventId = ''

test.beforeAll(async () => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? ''
  if (url === '' || key === '') return
  if (!isSafeSupabaseTarget(url)) throw new Error('admin-reminders-auth needs local or DEV Supabase')
  sb = createClient(url, key)

  const start = Date.now() + 2 * 86_400_000
  const title = `E2E Reminders ${RUN}`
  const { data: ev, error } = await sb
    .from('calendar_events')
    .insert({ title, start_time: new Date(start).toISOString(), end_time: new Date(start + 3_600_000).toISOString(), week_number: 1, source: 'portal' })
    .select('id')
    .single()
  if (error || !ev) throw new Error(`seed event: ${error?.message ?? 'no row'}`)
  eventId = ev.id

  const { error: qError } = await sb.from('notification_queue').insert({
    event_id: eventId,
    type: 'event_reminder_1h',
    channel: 'email',
    status: 'pending',
    payload: { email: EMAIL, name: NAME, event_title: title },
    send_at: new Date(start - 3_600_000).toISOString(),
    attempts: 0,
    max_attempts: 3,
  })
  if (qError) throw new Error(`seed reminder: ${qError.message}`)
})

test.afterAll(async () => {
  if (!sb || eventId === '') return
  await sb.from('notification_queue').delete().eq('event_id', eventId)
  await sb.from('calendar_events').delete().eq('id', eventId)
})

test.describe('admin reminder lists @auth', () => {
  test('the event hub names the person a reminder goes to', async ({ page }) => {
    test.skip(sb === null, 'no SUPABASE_SERVICE_ROLE_KEY')
    await signInAndGoto(page, ADMIN_EMAIL, `/admin/calendar/${eventId}`)
    await page.getByRole('tab', { name: 'Reminders' }).click() // 2612-DEV-1076
    await expect(page.getByText(NAME).filter({ visible: true }).first()).toBeVisible({ timeout: 15_000 })
    await expect(page.getByText(EMAIL).filter({ visible: true }).first()).toBeVisible()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow).toBeLessThanOrEqual(0)
  })

  test('Settings → Reminders names them too', async ({ page }) => {
    test.skip(sb === null, 'no SUPABASE_SERVICE_ROLE_KEY')
    // signInAndGoto compares the bare path, so the tab is opened after it.
    await signInAndGoto(page, ADMIN_EMAIL, '/admin/settings')
    await page.goto('/admin/settings?tab=reminders')
    await expect(page.getByText(NAME).filter({ visible: true }).first()).toBeVisible({ timeout: 15_000 })
  })
})
