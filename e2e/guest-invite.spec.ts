import { test, expect } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { randomUUID } from 'crypto'
import { clearEventTickets } from './ticket-fixtures'

/**
 * Guest-invite event-change/cancel notification suite (issue 2607-DEV-592,
 * part 6/6 of the guest-invite milestone). Covers the public register/join
 * flow end to end plus the tracked email sends, by querying
 * notification_delivery_log directly through a Supabase service client built
 * from the run's env (Playwright loads the DEV credentials).
 *
 * Seeds its own free online event and two profiles' share links (2612-DEV-926:
 * the register page is the ticket flow). Skips
 * gracefully when SUPABASE_SERVICE_ROLE_KEY isn't present in the environment
 * at all — the advisory "390px smoke vs preview" CI job (preview-smoke.yml)
 * runs mobile-390 against a live preview URL without DB credentials, since
 * it only smoke-tests public pages.
 *
 * Test data is namespaced under a unique run id and cleaned up in afterAll.
 */

const TEST_RUN_ID = randomUUID().slice(0, 8)
const GUEST_EMAIL = `e2e-guest-invite-${TEST_RUN_ID}@example.com`
const REVOKED_EMAIL = `e2e-guest-invite-revoked-${TEST_RUN_ID}@example.com`
const GUEST_NAME = 'E2E Guest Invite'
const MEETING_URL = `https://meet.example.com/e2e-guest-${TEST_RUN_ID}`

function svc(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return null
  return createClient(url, key)
}

type Fixture = {
  eventId: string
  shareToken: string
  revokedShareToken: string
  visitToken: string
  shareLinkIds: string[]
}

let sb: SupabaseClient | null = null
let fx: Fixture | null = null

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  sb = svc()
  if (!sb) {
    fx = null
    return
  }

  // Two profiles: one active link per profile and event is allowed, and the
  // open-counting test needs a link of its own.
  const { data: profiles } = await sb
    .from('profiles')
    .select('id')
    .limit(2)
  const [profile, visitOwner] = profiles ?? []
  if (!profile || !visitOwner) {
    fx = null
    return
  }

  // Its own free online event (2612-DEV-926): every open event is ticketed
  // now, and one borrowed from the DB might be paid or in person.
  const now = Date.now()
  const { data: event, error: eventError } = await sb
    .from('calendar_events')
    .insert({
      title: `E2E Guest Invite ${TEST_RUN_ID}`,
      start_time: new Date(now + 2 * 3600_000).toISOString(),
      end_time: new Date(now + 3 * 3600_000).toISOString(),
      week_number: 1,
      allow_guest_registration: true,
      meeting_url: MEETING_URL,
    })
    .select('id')
    .single()
  if (eventError || !event) throw new Error(`Failed to seed the guest-invite event: ${eventError?.message ?? 'no row'}`)

  const shareToken = `e2e-share-${TEST_RUN_ID}`
  const revokedShareToken = `e2e-share-revoked-${TEST_RUN_ID}`
  const visitToken = `e2e-share-visit-${TEST_RUN_ID}`

  const { data: links, error } = await sb
    .from('event_share_links')
    .insert([
      { profile_id: profile.id, event_id: event.id, token: shareToken, share_method: 'clipboard' },
      { profile_id: profile.id, event_id: event.id, token: revokedShareToken, share_method: 'clipboard', revoked_at: new Date().toISOString() },
      { profile_id: visitOwner.id, event_id: event.id, token: visitToken, share_method: 'clipboard' },
    ])
    .select('id')
  if (error || !links) throw new Error(`Failed to seed share links: ${error?.message ?? 'no rows'}`)

  fx = { eventId: event.id, shareToken, revokedShareToken, visitToken, shareLinkIds: links.map(l => l.id) }
})

test.afterAll(async () => {
  if (!sb || !fx) return
  await clearEventTickets(sb, [fx.eventId])
  await sb.from('event_share_links').delete().eq('event_id', fx.eventId)
  await sb.from('calendar_events').delete().eq('id', fx.eventId)
})

function skipIfUnseeded() {
  test.skip(fx === null, 'no SUPABASE_SERVICE_ROLE_KEY, or fewer than two profiles in this DB')
}

async function placeOf(email: string) {
  const { data, error } = await sb!
    .from('ticket_admissions')
    .select('id, status, mode, share_link_id, join_clicked_at')
    .eq('event_id', fx!.eventId)
    .eq('attendee_email', email)
    .maybeSingle()
  if (error) throw new Error(`Failed to read the place: ${error.message}`)
  return data
}

// -- register with a share link → a place, credited, and its email ------------
// 2612-DEV-926: a guest registers as a ticket admission. 2611-DEV-885 (ADR-022):
// mail scanners load the emailed link too, so opening it is never a click; only
// pressing Join is.

test('register with a share link: credited place, its email, and only the Join press is a click', async ({ page, browser }) => {
  skipIfUnseeded()
  const { eventId, shareToken } = fx!

  await page.goto(`/events/${eventId}/register?share=${shareToken}`)
  await page.fill('#ticket-name', GUEST_NAME)
  await page.fill('#ticket-email', GUEST_EMAIL)
  await page.getByRole('button', { name: /^register$/i }).click()
  await expect(page.getByText('You are registered.')).toBeVisible({ timeout: 15_000 })

  const place = await placeOf(GUEST_EMAIL)
  expect(place).toMatchObject({ status: 'active', mode: 'online', share_link_id: fx!.shareLinkIds[0] })
  expect(place!.join_clicked_at).toBeNull()

  // The join-page link email, sent after the response.
  await expect
    .poll(
      async () => {
        const { count } = await sb!
          .from('notification_delivery_log')
          .select('id', { count: 'exact', head: true })
          .eq('template', 'ticket_link')
          .eq('recipient', GUEST_EMAIL)
        return count ?? 0
      },
      { timeout: 15_000 },
    )
    .toBeGreaterThan(0)

  // Another browser opening the emailed link (a scanner, say) claims nothing.
  const other = await browser.newContext()
  try {
    const scanner = await other.newPage()
    await scanner.goto(`/events/${eventId}/join?a=${place!.id}`)
    await expect(scanner.getByRole('button', { name: /join the meeting/i })).toBeVisible({ timeout: 15_000 })
    expect((await placeOf(GUEST_EMAIL))?.join_clicked_at).toBeNull()
  } finally {
    await other.close()
  }

  // The registering browser holds the place: Join goes straight to the meeting.
  await page.context().route(MEETING_URL, (route) => route.fulfill({ status: 200, body: 'meeting' }))
  await page.getByRole('button', { name: /join the meeting/i }).click()
  await page.waitForURL(MEETING_URL, { timeout: 15_000 })
  await expect.poll(async () => (await placeOf(GUEST_EMAIL))?.join_clicked_at ?? null, { timeout: 10_000 }).not.toBeNull()
})

// -- revoked share link → registers, credits nobody ---------------------------

test('a revoked share link still registers, crediting nobody', async ({ page }) => {
  skipIfUnseeded()
  const { eventId, revokedShareToken } = fx!

  await page.goto(`/events/${eventId}/register?share=${revokedShareToken}`)
  await page.fill('#ticket-name', GUEST_NAME)
  await page.fill('#ticket-email', REVOKED_EMAIL)
  await page.getByRole('button', { name: /^register$/i }).click()
  await expect(page.getByText('You are registered.')).toBeVisible({ timeout: 15_000 })
  expect(await placeOf(REVOKED_EMAIL)).toMatchObject({ status: 'active', share_link_id: null })
})

// -- 2612-DEV-921: an open counts only when the page's script runs ------------
// Link-preview bots fetch the HTML and run nothing, like the plain request here.

test('a browser opening a share link is counted; a plain fetch is not', async ({ page, request }) => {
  skipIfUnseeded()
  const { eventId, visitToken } = fx!
  const visits = async () => {
    const { data } = await sb!
      .from('share_link_visits')
      .select('opens, link:event_share_links!inner(token)')
      .eq('link.token', visitToken)
    return (data ?? []).reduce((n, v) => n + (v.opens as number), 0)
  }

  const res = await request.get(`/events/${eventId}/register?share=${visitToken}`)
  expect(res.ok()).toBe(true)
  await page.waitForTimeout(1_500)
  expect(await visits(), 'a fetch that runs no script records nothing').toBe(0)

  await page.goto(`/events/${eventId}/register?share=${visitToken}`)
  await expect.poll(visits, { timeout: 15_000 }).toBe(1)
})

// -- bg-language variant renders Bulgarian copy -------------------------------

test('bg-language variant renders Bulgarian copy on the register page', async ({ page, context }) => {
  skipIfUnseeded()
  const { eventId } = fx!

  await context.addCookies([
    { name: 'tevd_lang', value: 'bg', url: process.env.BASE_URL ?? 'http://localhost:3400' },
  ])

  await page.goto(`/events/${eventId}/register`)
  await expect(page.getByText('Вашето име')).toBeVisible()
  await expect(page.getByText('Вашият имейл')).toBeVisible()
})

// -- 390px viewport: no horizontal overflow -----------------------------------

test.describe('390px viewport', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('register page has no horizontal overflow at 390px', async ({ page }) => {
    skipIfUnseeded()
    const { eventId } = fx!

    await page.goto(`/events/${eventId}/register`)
    const scrollWidth = await page.evaluate(() => document.scrollingElement?.scrollWidth ?? 0)
    expect(
      scrollWidth,
      `horizontal overflow on the register page: content is ${scrollWidth}px wide at a 390px viewport`,
    ).toBeLessThanOrEqual(390)
  })
})

// -- anonymous list payload carries no meeting link ---------------------------

// 2608-DEV-703 / epic #702 D8. /api/calendar is on the public allowlist
// (lib/public-routes.ts) and resolves sessionless callers to role 'guest', so
// this is exactly the payload an anonymous visitor receives. Runs outside the
// serial chain above and needs neither the fixture nor service credentials —
// but when SUPABASE_SERVICE_ROLE_KEY IS present, it seeds its own guest-visible
// event so the meeting_url assertion below is never vacuous.
test.describe('anonymous /api/calendar payload', () => {
  test.describe.configure({ mode: 'default' })

  test('never carries meeting_url', async ({ request }) => {
    const client = svc()
    let seededEventId: string | null = null

    if (client) {
      const now = Date.now()
      const { data: seeded } = await client
        .from('calendar_events')
        .insert({
          title: `e2e-anon-payload-${TEST_RUN_ID}`,
          // access_roles defaults to all roles (incl. guest) — no override needed.
          start_time: new Date(now + 3600000).toISOString(),
          end_time: new Date(now + 7200000).toISOString(),
          week_number: 1,
          meeting_url: 'https://example.com/should-not-leak',
        })
        .select('id')
        .single()
      seededEventId = seeded?.id ?? null
    }

    try {
      const res = await request.get('/api/calendar')
      expect(res.ok(), `GET /api/calendar returned ${res.status()}`).toBe(true)

      const events = (await res.json()) as Array<Record<string, unknown>>
      expect(Array.isArray(events)).toBe(true)

      // Only reachable without a seeded event when SUPABASE_SERVICE_ROLE_KEY is
      // absent (e.g. the preview-smoke CI job) — make that visible as a skip
      // rather than a green tick on a DB with no guest-visible events.
      test.skip(
        seededEventId === null && events.length === 0,
        'no SUPABASE_SERVICE_ROLE_KEY to seed a guest-visible event, and none exist in this DB',
      )

      const leaking = events.filter(e => 'meeting_url' in e)
      expect(
        leaking,
        `meeting_url present on ${leaking.length}/${events.length} events in the anonymous payload`,
      ).toEqual([])
    } finally {
      if (seededEventId) await client!.from('calendar_events').delete().eq('id', seededEventId)
    }
  })
})
