import { test, expect, type Locator, type Page } from '@playwright/test'
import { clerk } from '@clerk/testing/playwright'
import { gotoProtected } from './auth-helpers'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { randomUUID } from 'crypto'
import { isSafeSupabaseTarget } from '../scripts/lib/safe-supabase-target'

/**
 * 2611-DEV-825: a cancelled event stays on the calendar, marked, at 390px, and
 * nothing on it can be acted on: no Attend, no meeting link, and its guest
 * registration page says it was cancelled. The event is cancelled through
 * cancel_event with a guest attached, the way every caller does it.
 */
const MEMBER_EMAIL = process.env.E2E_CLERK_MEMBER_EMAIL ?? 'e2e-member-tevd-portal@example.com'
const RUN = randomUUID().slice(0, 8)
const TITLE = `E2E Cancelled ${RUN}`
const MEETING_URL = `https://meet.example.com/e2e-cancelled-${RUN}`

test.use({ viewport: { width: 390, height: 844 } })

let sb: SupabaseClient | null = null
let eventId: string | null = null

test.beforeAll(async () => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? ''
  if (url === '' || key === '') return
  if (!isSafeSupabaseTarget(url)) throw new Error('event-cancelled-auth needs local or DEV Supabase')
  sb = createClient(url, key)

  const now = Date.now()
  const { data: event, error } = await sb
    .from('calendar_events')
    .insert({
      title: TITLE,
      start_time: new Date(now + 3_600_000).toISOString(),
      end_time: new Date(now + 7_200_000).toISOString(),
      week_number: 1,
      allow_guest_registration: true,
      meeting_url: MEETING_URL,
    })
    .select('id')
    .single()
  if (error || !event) throw new Error(`seed event: ${error?.message ?? 'no row'}`)
  eventId = event.id

  const guest = await sb.from('guest_registrations').insert({
    event_id: eventId,
    name: 'E2E Cancelled Guest',
    email: `e2e-cancelled-${RUN}@example.com`,
    token: randomUUID(),
    expires_at: new Date(now + 30 * 86_400_000).toISOString(),
    status: 'confirmed',
  })
  if (guest.error) throw new Error(`seed guest: ${guest.error.message}`)

  const { data: outcome, error: cancelError } = await sb.rpc('cancel_event', { p_event_id: eventId, p_source: 'admin' })
  if (cancelError) throw new Error(`cancel_event: ${cancelError.message}`)
  expect(outcome).toBe('cancelled')
})

test.afterAll(async () => {
  if (!sb || !eventId) return
  await sb.from('guest_registrations').delete().eq('event_id', eventId)
  await sb.from('calendar_events').delete().eq('id', eventId)
})

// CalendarClient renders the mobile and desktop trees at once (see member-attend-auth).
function visible(page: Page, locator: Locator): Locator {
  return locator.and(page.locator(':visible'))
}

test.describe('cancelled event @auth', () => {
  test('is marked on the calendar and offers nothing to act on', async ({ page }) => {
    test.skip(sb === null, 'no SUPABASE_SERVICE_ROLE_KEY')
    await page.goto('/')
    await clerk.signIn({ page, emailAddress: MEMBER_EMAIL })
    await gotoProtected(page, '/calendar')

    const button = visible(page, page.locator('[role="row"] button', { hasText: TITLE })).first()
    await expect(button, `cancelled event "${TITLE}" not on the month view`).toBeVisible({ timeout: 15_000 })
    await expect(button).toHaveCSS('text-decoration-line', 'line-through')
    // Pills are laid over the grid, not inside a day cell; the cell's label names the day's events.
    await expect(visible(page, page.locator(`[role="gridcell"][aria-label*="${TITLE} (Cancelled)"]`))).toHaveCount(1)
    await button.click()

    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText(TITLE, { timeout: 15_000 })
    await expect(dialog.getByRole('status').filter({ hasText: 'This event has been cancelled.' })).toBeVisible()
    await expect(dialog.getByText('Cancelled', { exact: true })).toBeVisible()
    await expect(dialog.getByRole('button', { name: /^attend$/i })).toHaveCount(0)
    await expect(page.locator(`a[href="${MEETING_URL}"]`)).toHaveCount(0)
    await expect(page.getByText(/attend to see the meeting link/i)).toHaveCount(0)

    const width = await page.evaluate(() => document.documentElement.scrollWidth)
    expect(width, 'no horizontal overflow at 390px').toBeLessThanOrEqual(390)
  })

  test('its guest registration page says it was cancelled', async ({ page }) => {
    test.skip(sb === null, 'no SUPABASE_SERVICE_ROLE_KEY')
    await page.goto(`/events/${eventId}/register`)
    // 2612-DEV-926: the register page is the ticket flow, with its own copy.
    await expect(visible(page, page.getByText('This session is cancelled.'))).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole('button', { name: /register/i })).toHaveCount(0)
  })
})
