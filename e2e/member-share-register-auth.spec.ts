import { test, expect, type Locator, type Page } from '@playwright/test'
import { signInAndWaitForSession } from './auth-helpers'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { randomUUID } from 'crypto'
import { clearEventTickets } from './ticket-fixtures'

/**
 * A signed-in member opening a `?share=` link on /events/[id]/register
 * (2608-DEV-708; a ticket admission since 2612-DEV-926): the form is filled
 * from their account and locked, registering credits the inviter, never
 * themself, and a full event takes a request for a place.
 *
 * Runs under the 'authenticated' project (see playwright.config.ts), same
 * reason as member-attend-auth.spec.ts: mobile-390/desktop run in
 * preview-smoke.yml against a live Vercel Preview with no Clerk secrets, so
 * clerk.signIn() dies on bot protection there. Requires local Supabase + a
 * seeded Clerk test-instance member (scripts/seed-clerk-test-users.js).
 * Never target a preview/prod-DB deployment.
 */

const MEMBER_EMAIL = process.env.E2E_CLERK_MEMBER_EMAIL ?? 'e2e-member-tevd-portal@example.com'
const TEST_RUN_ID = randomUUID().slice(0, 8)
const EVENT_TITLE = `E2E Member Share Register ${TEST_RUN_ID}`
const INVITER_TOKEN = `e2e-inviter-${TEST_RUN_ID}`
const OWN_TOKEN = `e2e-own-${TEST_RUN_ID}`
const MEETING_URL = `https://meet.example.com/e2e-share-${TEST_RUN_ID}`

function svc(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (url === undefined || url === '' || key === undefined || key === '') return null
  return createClient(url, key)
}

let sb: SupabaseClient | null = null
let eventId: string | null = null
let memberProfileId: string | null = null
let inviterProfileId: string | null = null
let inviterLinkId: string | null = null
let ownLinkId: string | null = null
let inviterName: string | null = null

test.beforeAll(async () => {
  sb = svc()
  if (!sb) return

  const { data: profile } = await sb
    .from('profiles')
    .select('id, role')
    .eq('contact_email', MEMBER_EMAIL)
    .maybeSingle()

  // Member attend is 403 for role 'guest' — the seeded test member must
  // already be promoted, the same precondition member-attend-auth relies on.
  if (!profile || profile.role === 'guest') return
  memberProfileId = profile.id

  // The inviter is any OTHER profile with a name to render: the panel credits
  // `first_name + ' ' + last_name`, so a nameless row would make the
  // "Invited by" assertion vacuous.
  const { data: inviter } = await sb
    .from('profiles')
    .select('id, first_name, last_name')
    .neq('id', memberProfileId)
    .not('first_name', 'is', null)
    .limit(1)
    .maybeSingle()

  if (!inviter) return
  inviterProfileId = inviter.id
  inviterName = `${inviter.first_name ?? ''} ${inviter.last_name ?? ''}`.trim()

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

  // Skipping is reserved for missing credentials or an unseeded member
  // (skipIfUnseeded, below) — a DB/schema/permission failure must fail loudly.
  if (insertError || !event) {
    throw new Error(`Failed to seed event for member-share-register-auth: ${insertError?.message ?? 'no row returned'}`)
  }
  eventId = event.id

  const { data: links, error: linkError } = await sb
    .from('event_share_links')
    .insert([
      { profile_id: inviterProfileId, event_id: eventId, token: INVITER_TOKEN, share_method: 'clipboard' },
      { profile_id: memberProfileId,  event_id: eventId, token: OWN_TOKEN,     share_method: 'clipboard' },
    ])
    .select('id, profile_id')

  if (linkError || !links) {
    throw new Error(`Failed to seed share links: ${linkError?.message ?? 'no rows returned'}`)
  }
  inviterLinkId = links.find((l) => l.profile_id === inviterProfileId)?.id ?? null
  ownLinkId     = links.find((l) => l.profile_id === memberProfileId)?.id ?? null
})

test.afterAll(async () => {
  if (!sb) return
  if (eventId) {
    await clearPlaces()
    await sb.from('event_share_links').delete().eq('event_id', eventId)
    await sb.from('calendar_events').delete().eq('id', eventId)
  }
})

function skipIfUnseeded() {
  test.skip(
    sb === null || eventId === null || memberProfileId === null || inviterLinkId === null,
    'no SUPABASE_SERVICE_ROLE_KEY, no member profile for E2E_CLERK_MEMBER_EMAIL, or no second named profile to act as inviter — run: npm run e2e:seed-clerk',
  )
}

/** Every place on the event, and its pass: each test starts unregistered. */
async function clearPlaces() {
  await clearEventTickets(sb!, [eventId!])
}

async function memberPlace() {
  const { data, error } = await sb!
    .from('ticket_admissions')
    .select('status, share_link_id, mode, ticket_passes!inner(holder_profile_id)')
    .eq('event_id', eventId!)
    .eq('ticket_passes.holder_profile_id', memberProfileId!)
    .order('created_at')
  if (error) throw new Error(`Failed to read the member's place: ${error.message}`)
  return data[0] ?? null
}

/**
 * `/events/:id/register` is PUBLIC, so gotoProtected cannot help: without a
 * server-side session the page still renders, as the anonymous form. So the
 * wait goes on the session itself, before the navigation (2608-DEV-734).
 */
async function signInAsMember(page: Page) {
  await signInAndWaitForSession(page, MEMBER_EMAIL)
}

function visible(page: Page, locator: Locator): Locator {
  return locator.and(page.locator(':visible'))
}

const submit = (page: Page) => visible(page, page.getByRole('button', { name: /^register$/i }))

/** A member's form is their account: the address is theirs and locked. */
async function expectMemberForm(page: Page) {
  const email = page.locator('input#ticket-email')
  // The verified Clerk sign-in address; the test instance may add a +alias.
  const [user, domain] = MEMBER_EMAIL.toLowerCase().split('@')
  await expect(email).toHaveValue(new RegExp(`^${user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\+[^@]+)?@${domain.replace(/\./g, '\\.')}$`), { timeout: 15_000 })
  await expect(email).toHaveAttribute('readonly', '')
}

test.describe('recognised member on the share/register page @auth', () => {
  test("member on an inviter's link registers and credits the inviter", async ({ page }) => {
    skipIfUnseeded()
    await clearPlaces()

    await signInAsMember(page)
    await page.goto(`/events/${eventId}/register?share=${INVITER_TOKEN}`)
    await expectMemberForm(page)
    // The meeting itself never reaches the page (ADR-022).
    await expect(page.locator(`a[href="${MEETING_URL}"]`)).toHaveCount(0)

    await submit(page).click()
    await expect(visible(page, page.getByText(/you are registered/i))).toBeVisible({ timeout: 15_000 })
    await expect(visible(page, page.getByRole('button', { name: /join the meeting/i }))).toBeVisible()
    await expect(page.locator(`a[href="${MEETING_URL}"]`)).toHaveCount(0)

    const place = await memberPlace()
    expect(place).toMatchObject({ status: 'active', mode: 'online', share_link_id: inviterLinkId })
  })

  test('member on their OWN link registers with share_link_id left null', async ({ page }) => {
    skipIfUnseeded()
    await clearPlaces()

    await signInAsMember(page)
    await page.goto(`/events/${eventId}/register?share=${OWN_TOKEN}`)
    await expectMemberForm(page)
    await submit(page).click()
    await expect(visible(page, page.getByText(/you are registered/i))).toBeVisible({ timeout: 15_000 })

    // Self-attribution guard: lib/server/tickets/free-registration.ts.
    expect((await memberPlace())?.share_link_id).toBeNull()
    expect(ownLinkId).not.toBeNull()
  })

  test('a full event takes a request for a place instead', async ({ page }) => {
    skipIfUnseeded()
    await clearPlaces()

    try {
      const { error } = await sb!.from('calendar_events').update({ online_capacity: 0 }).eq('id', eventId!)
      if (error) throw new Error(`Failed to fill the event: ${error.message}`)

      await signInAsMember(page)
      await page.goto(`/events/${eventId}/register?share=${INVITER_TOKEN}`)
      await expectMemberForm(page)
      await submit(page).click()

      await expect(visible(page, page.getByText(/no places left/i))).toBeVisible({ timeout: 15_000 })
      await visible(page, page.getByRole('button', { name: /request a place/i })).click()
      await expect(visible(page, page.getByText(/your request is in/i))).toBeVisible({ timeout: 15_000 })
      expect(await memberPlace()).toMatchObject({ status: 'waitlisted', share_link_id: inviterLinkId })
    } finally {
      // Restored even on failure: the other tests share the event.
      await sb!.from('calendar_events').update({ online_capacity: null }).eq('id', eventId!)
    }
  })

  test('logged-out visitor on the same URL gets an open form', async ({ page }) => {
    skipIfUnseeded()

    await page.goto(`/events/${eventId}/register?share=${INVITER_TOKEN}`)
    await expect(page.locator('input#ticket-name')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('input#ticket-email')).toHaveValue('')
    await expect(page.locator('input#ticket-email')).not.toHaveAttribute('readonly', '')
  })
})

// -- 390px ---------------------------------------------------------------------

test.describe('member register form at 390px @auth', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('the form fits the mobile layout and its button stays tappable', async ({ page }) => {
    skipIfUnseeded()
    await clearPlaces()

    await signInAsMember(page)
    await page.goto(`/events/${eventId}/register?share=${INVITER_TOKEN}`)
    await expectMemberForm(page)

    const box = await submit(page).boundingBox()
    expect(box, 'register button has no layout box at 390px').not.toBeNull()
    expect(box!.width).toBeLessThanOrEqual(390)
    expect(box!.height).toBeGreaterThanOrEqual(44)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow).toBeLessThanOrEqual(0)
  })
})

// -- 2612-DEV-1082: Zoom meetings, imported with guest registration off ---------

test.describe('sharing a Zoom meeting from the calendar popup @auth', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  const zoomIds: string[] = []

  /** As the Zoom import writes it: the flag off, the price on its product. */
  async function seedZoomMeeting(kind: 'free_registration' | 'single'): Promise<string> {
    const now = Date.now()
    const { data, error } = await sb!
      .from('calendar_events')
      .insert({
        title: `E2E Zoom ${kind} ${TEST_RUN_ID}`,
        start_time: new Date(now + 3600_000).toISOString(),
        end_time: new Date(now + 7200_000).toISOString(),
        week_number: 1,
        source: 'zoom',
        event_type: 'online',
        allow_guest_registration: false,
        meeting_url: MEETING_URL,
      })
      .select('id')
      .single()
    if (error) throw new Error(`Failed to seed a Zoom meeting: ${error.message}`)
    zoomIds.push(data.id)
    const { error: productError } = await sb!
      .from('ticket_products')
      .insert({ event_id: data.id, kind, price_cents: kind === 'single' ? 500 : 0, entries: 1 })
    if (productError) throw new Error(`Failed to seed its product: ${productError.message}`)
    return data.id
  }

  /** The address opens the agenda at the event; a tap on it opens the popup. */
  async function openZoomPopup(page: Page, id: string, kind: string): Promise<Locator> {
    await page.goto(`/calendar?event=${id}`)
    const card = visible(page, page.getByRole('button', { name: `E2E Zoom ${kind} ${TEST_RUN_ID}` })).first()
    await expect(card).toBeVisible({ timeout: 15_000 })
    const dialog = page.getByRole('dialog')
    // The first tap can land before hydration.
    await expect(async () => {
      if (!(await dialog.isVisible())) await card.click()
      await expect(dialog).toBeVisible({ timeout: 2_000 })
    }).toPass({ timeout: 15_000 })
    return dialog
  }

  test.afterAll(async () => {
    if (!sb || zoomIds.length === 0) return
    await clearEventTickets(sb, zoomIds)
    await sb.from('event_share_links').delete().in('event_id', zoomIds)
    await sb.from('calendar_events').delete().in('id', zoomIds)
  })

  test('a free one has Share and QR, and a guest on the link is credited to the member', async ({ page, browser }) => {
    skipIfUnseeded()
    const id = await seedZoomMeeting('free_registration')

    await signInAsMember(page)
    const dialog = await openZoomPopup(page, id, 'free_registration')
    await expect(dialog.getByRole('button', { name: /share event/i })).toBeVisible({ timeout: 15_000 })
    // QR, not Share: the native share sheet cannot be driven from a test.
    await dialog.getByRole('button', { name: /qr code/i }).click()
    await expect(page.getByText('Scan to register')).toBeVisible({ timeout: 15_000 })
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow).toBeLessThanOrEqual(0)

    const { data: link, error } = await sb!
      .from('event_share_links').select('id, token').eq('event_id', id).eq('profile_id', memberProfileId!).single()
    if (error) throw new Error(`No share link was made: ${error.message}`)

    const guestContext = await browser.newContext()
    try {
      const guest = await guestContext.newPage()
      await guest.goto(`/events/${id}/register?share=${link.token}`)
      await guest.fill('#ticket-name', 'E2E New Person')
      await guest.fill('#ticket-email', `e2e-zoom-share-${TEST_RUN_ID}@example.com`)
      await submit(guest).click()
      await expect(guest.getByText('You are registered.')).toBeVisible({ timeout: 15_000 })
    } finally {
      await guestContext.close()
    }
    const { data: places } = await sb!.from('ticket_admissions').select('share_link_id').eq('event_id', id)
    expect(places).toEqual([{ share_link_id: link.id }])
  })

  test('a paid one offers no share, and the route refuses it', async ({ page }) => {
    skipIfUnseeded()
    const id = await seedZoomMeeting('single')

    await signInAsMember(page)
    const dialog = await openZoomPopup(page, id, 'single')
    // The ticket line is there, so the event has loaded.
    await expect(dialog.locator(`a[href^="/events/${id}/buy"]`).first()).toBeVisible({ timeout: 15_000 })
    await expect(dialog.getByRole('button', { name: /share event/i })).toHaveCount(0)
    const res = await page.request.post('/api/profile/event-shares', { data: { event_id: id, share_method: 'clipboard' } })
    expect(res.status()).toBe(400)
  })
})
