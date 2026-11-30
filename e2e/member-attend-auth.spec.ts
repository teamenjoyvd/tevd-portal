import { test, expect, type Locator, type Page } from '@playwright/test'
import { clerk } from '@clerk/testing/playwright'
import { gotoProtected, signInAndWaitForSession } from './auth-helpers'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { randomUUID } from 'crypto'

/**
 * One-tap Join for members (2612-DEV-926, replacing 2608-DEV-706's Attend): on a
 * free online event the popup's Join registers the member as a ticket admission
 * and opens the join page, where the next press enters the meeting. Against a
 * real seeded event and a real Clerk-authenticated member.
 *
 * Runs under the 'authenticated' project (see playwright.config.ts) — same
 * reason as payments-guest.spec.ts: mobile-390/desktop run in preview-smoke.yml
 * against a live Vercel Preview with no Clerk secrets, so clerk.signIn() fails
 * there. Requires local Supabase + a seeded Clerk test-instance member (see
 * scripts/seed-clerk-test-users.js). Never target a preview/prod-DB deployment.
 */

const MEMBER_EMAIL = process.env.E2E_CLERK_MEMBER_EMAIL ?? 'e2e-member-tevd-portal@example.com'
const TEST_RUN_ID = randomUUID().slice(0, 8)
const EVENT_TITLE = `E2E Member Attend ${TEST_RUN_ID}`
const MEETING_URL = `https://meet.example.com/e2e-${TEST_RUN_ID}`

function svc(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (url === undefined || url === '' || key === undefined || key === '') return null
  return createClient(url, key)
}

let sb: SupabaseClient | null = null
let eventId: string | null = null
let memberProfileId: string | null = null

test.beforeAll(async () => {
  sb = svc()
  if (!sb) return

  const { data: profile } = await sb
    .from('profiles')
    .select('id, role')
    .eq('contact_email', MEMBER_EMAIL)
    .maybeSingle()

  // Member attend is 403 for role 'guest' — the seeded test member must
  // already be promoted, same precondition payments-guest.spec.ts relies on.
  if (!profile || profile.role === 'guest') return
  memberProfileId = profile.id

  const now = Date.now()
  const { data: event, error: insertError } = await sb
    .from('calendar_events')
    .insert({
      title: EVENT_TITLE,
      start_time: new Date(now + 3600_000).toISOString(),
      end_time: new Date(now + 7200_000).toISOString(),
      week_number: 1,
      allow_guest_registration: true,
      meeting_url: MEETING_URL,
    })
    .select('id')
    .single()

  // Skipping is reserved for missing credentials or an intentionally-absent
  // seeded member (skipIfUnseeded, below) — a DB/schema/permission failure
  // here must fail loudly, not silently masquerade as "unseeded".
  if (insertError || !event) {
    throw new Error(`Failed to seed event for member-attend-auth: ${insertError?.message ?? 'no row returned'}`)
  }
  eventId = event.id
})

test.afterAll(async () => {
  if (!sb) return
  if (eventId) {
    await clearMemberPlaces()
    await sb.from('ticket_products').delete().eq('event_id', eventId)
    await sb.from('calendar_events').delete().eq('id', eventId)
  }
})

function skipIfUnseeded() {
  test.skip(
    sb === null || eventId === null || memberProfileId === null,
    'no SUPABASE_SERVICE_ROLE_KEY, or no member profile for E2E_CLERK_MEMBER_EMAIL — run: npm run e2e:seed-clerk',
  )
}

// CalendarClient renders both the mobile and desktop DOM trees at once (one
// hidden via CSS per breakpoint, not unmounted) — see e2e/calendar.spec.ts.
// Every grid-event query must be scoped to the visible tree, or `.first()`
// can lock onto the CSS-hidden twin and time out waiting for it to show.
function visible(page: Page, locator: Locator): Locator {
  return locator.and(page.locator(':visible'))
}

type Place = { id: string; status: string; mode: string; admitted_via: string; zoom_join_link: string | null; join_clicked_at: string | null; pass_id: string }

/** The member's places for the event, newest last. */
async function memberPlaces(): Promise<Place[]> {
  const { data, error } = await sb!
    .from('ticket_admissions')
    .select('id, status, mode, admitted_via, zoom_join_link, join_clicked_at, pass_id, ticket_passes!inner(holder_profile_id)')
    .eq('event_id', eventId!)
    .eq('ticket_passes.holder_profile_id', memberProfileId!)
    .order('created_at')
  if (error) throw new Error(`Failed to read member places: ${error.message}`)
  return data as unknown as Place[]
}

/**
 * Removes every place on the event, so each test starts with the member
 * unregistered. Fails loudly: a silent cleanup failure leaves the member
 * registered and the caller fails much later on a missing button.
 */
async function clearMemberPlaces() {
  const { data: rows, error } = await sb!.from('ticket_admissions').select('id, pass_id').eq('event_id', eventId!)
  if (error) throw new Error(`Failed to list places: ${error.message}`)
  if (rows.length === 0) return
  // Revoking writes an audit row, which pins the place (ON DELETE RESTRICT).
  const { error: auditError } = await sb!.from('ticket_audit').delete().in('admission_id', rows.map((r) => r.id))
  if (auditError) throw new Error(`Failed to clear audit rows: ${auditError.message}`)
  const { error: delError } = await sb!.from('ticket_admissions').delete().eq('event_id', eventId!)
  if (delError) throw new Error(`Failed to clear places: ${delError.message}`)
  await sb!.from('ticket_audit').delete().in('pass_id', rows.map((r) => r.pass_id))
  const { error: passError } = await sb!.from('ticket_passes').delete().in('id', rows.map((r) => r.pass_id))
  if (passError) throw new Error(`Failed to clear passes: ${passError.message}`)
}

/** Registers the member without the UI, as the attend route would. */
async function seedMemberPlace() {
  await clearMemberPlaces()
  const { data: codes, error: codeError } = await sb!.rpc('new_pass_codes')
  if (codeError) throw new Error(`Failed to make pass codes: ${codeError.message}`)
  const c = (Array.isArray(codes) ? codes[0] : codes) as { unlock_code: string; qr_token: string }
  const { error } = await sb!.rpc('register_free_admission', {
    p_event_id: eventId!,
    p_name: 'E2E Member',
    p_email: MEMBER_EMAIL,
    p_profile_id: memberProfileId!,
    p_mode: 'online',
    p_admitted_via: 'registration',
    p_actor: null,
    p_unlock_code: c.unlock_code,
    p_qr_token: c.qr_token,
  })
  if (error) throw new Error(`Failed to seed member place: ${error.message}`)
}

async function openEventPopup(page: Page) {
  // gotoProtected, not page.goto: /calendar is authorised server-side, and a
  // goto issued right after clerk.signIn() can be decided against a cookie the
  // browser has not finished writing (2608-DEV-734, e2e/auth-helpers.ts).
  await gotoProtected(page, '/calendar')
  const eventButton = visible(page, page.locator('[role="row"] button', { hasText: EVENT_TITLE })).first()
  await expect(eventButton, `seeded event "${EVENT_TITLE}" not visible on the current month view`).toBeVisible({ timeout: 15_000 })
  await eventButton.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  // The dialog turns visible BEFORE the event detail resolves; wait for the
  // real title so callers never race the loading state.
  await expect(dialog).toContainText(EVENT_TITLE, { timeout: 15_000 })
}

test.describe('member one-tap Join @auth', () => {
  test('Join registers and opens the join page; only the press there is a click; Can\'t attend ends the place', async ({ page }) => {
    skipIfUnseeded()
    await clearMemberPlaces()

    await page.goto('/')
    await clerk.signIn({ page, emailAddress: MEMBER_EMAIL })
    await openEventPopup(page)

    // The meeting itself never reaches the popup (ADR-022).
    const dialog = page.getByRole('dialog')
    await expect(dialog.locator(`a[href="${MEETING_URL}"]`)).toHaveCount(0)
    await dialog.getByTestId('ticket-attend').click()

    // One tap: registered, and on the join page.
    await page.waitForURL(`**/events/${eventId}/join`, { timeout: 15_000 })
    await expect(page.getByRole('heading', { name: EVENT_TITLE })).toBeVisible({ timeout: 15_000 })
    const [place] = await memberPlaces()
    expect(place).toMatchObject({ status: 'active', mode: 'online', admitted_via: 'registration', zoom_join_link: MEETING_URL })
    // Loading the page is not a click.
    expect(place.join_clicked_at).toBeNull()

    await page.context().route(MEETING_URL, (route) => route.fulfill({ status: 200, body: 'meeting' }))
    await page.getByRole('button', { name: /join the meeting/i }).first().click()
    await page.waitForURL(MEETING_URL, { timeout: 15_000 })
    await expect.poll(async () => (await memberPlaces())[0]?.join_clicked_at ?? null, { timeout: 10_000 }).not.toBeNull()

    // Back in the popup: the place, its Join, and the way out.
    await openEventPopup(page)
    await expect(dialog.getByText(/you have a place/i)).toBeVisible({ timeout: 15_000 })
    await expect(dialog.getByRole('link', { name: /^join$/i })).toHaveAttribute('href', `/events/${eventId}/join`)
    await dialog.getByRole('button', { name: /can't attend/i }).click()
    await expect(page.getByText(/cancel your attendance\?/i)).toBeVisible()
    await page.getByRole('button', { name: /can't attend/i }).last().click()

    await expect.poll(async () => (await memberPlaces())[0]?.status, { timeout: 15_000 }).toBe('revoked')
    await expect(dialog.getByTestId('ticket-attend')).toBeVisible({ timeout: 15_000 })
  })
})

test.describe('member join page on any device @auth', () => {
  test('a signed-in member sees their own place without a link, and loading it stamps nothing', async ({ page }) => {
    skipIfUnseeded()
    await seedMemberPlace()

    // /events/(.*) is public, so the wait happens on the session itself (2608-DEV-734).
    await signInAndWaitForSession(page, MEMBER_EMAIL)
    await page.goto(`/events/${eventId}/join`)
    await expect(page.getByRole('heading', { name: EVENT_TITLE })).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole('button', { name: /join the meeting/i }).first()).toBeVisible()
    expect((await memberPlaces())[0]?.join_clicked_at).toBeNull()
  })

  test('an anonymous visitor gets no place to join, only the way to register', async ({ page }) => {
    skipIfUnseeded()
    await page.goto(`/events/${eventId}/join`)
    await expect(page.getByRole('heading', { name: EVENT_TITLE })).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole('button', { name: /join the meeting/i })).toHaveCount(0)
    await expect(page.getByRole('link', { name: /^register$/i })).toHaveAttribute('href', `/events/${eventId}/register`)
  })
})

// -- 2608-DEV-726: the action row is not tab-scoped ----------------------------

test.describe('popup actions survive the Registrations tab @auth', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('Join and Share stay visible while the Registrations tab is open', async ({ page }) => {
    skipIfUnseeded()
    // A member who has NOT registered yet opens the roster, then wants the button back.
    await clearMemberPlaces()

    await page.goto('/')
    await clerk.signIn({ page, emailAddress: MEMBER_EMAIL })
    await openEventPopup(page)

    const dialog = page.getByRole('dialog')
    const join = dialog.getByTestId('ticket-attend')
    const share = dialog.getByRole('button', { name: /share event/i })
    await expect(join).toBeVisible({ timeout: 15_000 })
    await expect(share).toBeVisible()

    // role="tab", not "button": EventActionsTabs sets an explicit role="tab".
    await dialog.getByRole('tab', { name: /registrations/i }).click()
    await expect(dialog.getByRole('tabpanel')).toBeVisible()
    await expect(join).toBeVisible()
    await expect(share).toBeVisible()

    // html { overflow-x: hidden } clips visually without shrinking scrollWidth,
    // so this still detects a real 390px overflow from the extra row.
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow).toBeLessThanOrEqual(0)
  })
})

// -- The popup's held-place row at 390px ---------------------------------------

test.describe('held place row at 390px @auth', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('Join + Add to calendar render inside the popup, and the calendar entry carries the join page', async ({ page }) => {
    skipIfUnseeded()
    await seedMemberPlace()

    await page.goto('/')
    await clerk.signIn({ page, emailAddress: MEMBER_EMAIL })
    await openEventPopup(page)

    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('link', { name: /^join$/i })).toHaveAttribute('href', `/events/${eventId}/join`, { timeout: 15_000 })

    // The dropdown is portaled to the body — assert it actually opens above the dialog.
    await page.getByRole('button', { name: /add to calendar/i }).click()
    const google = page.getByRole('menuitem', { name: /google calendar/i })
    await expect(google).toBeVisible()
    await expect(page.getByRole('menuitem', { name: /outlook/i })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: /\.ics/i })).toBeVisible()
    const href = (await google.getAttribute('href')) ?? ''
    expect(decodeURIComponent(href)).toContain(`/events/${eventId}/join`)
    expect(decodeURIComponent(href)).not.toContain(MEETING_URL)
  })
})
