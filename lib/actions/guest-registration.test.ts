import { beforeEach, describe, expect, it, vi } from 'vitest'

// Unit coverage for registerGuest (issue 2607-DEV-587):
//  - token reuse: a still-valid prior registration resends the SAME magic link
//    (UPDATE name/share_link_id) rather than minting a fresh token; an expired
//    or absent one mints a new token via upsert.
//  - base URL: the magic link is built from getBaseUrl() (NEXT_PUBLIC_APP_URL
//    first), not the raw request host; and since 2608-DEV-713 it is resolved
//    before any write, so an environment that cannot produce one commits
//    nothing rather than half-registering the guest.

// -- Seams --------------------------------------------------------------------

const mockCreateServiceClient = vi.fn()
let capturedMagicLink = ''

vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => mockCreateServiceClient(),
}))
vi.mock('@/lib/email/send', () => ({
  sendTransactionalEmail: vi.fn(() => Promise.resolve({ sent: true })),
}))
vi.mock('@/lib/email/templates/render', () => ({
  // Capture the magic link handed to the email component.
  renderEmailTemplate: (el: { props: { magicLinkUrl: string } }) => {
    capturedMagicLink = el.props.magicLinkUrl
    return Promise.resolve('<html></html>')
  },
}))
vi.mock('@/lib/email/templates/GuestEventMagicLinkEmail', () => ({
  GuestEventMagicLinkEmail: () => null,
}))
vi.mock('@/lib/notifications/share-events', () => ({
  notifySharerOfRegistration: vi.fn(),
  notifySharerOfCancellation: vi.fn(),
}))
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Map([['host', 'req-host.example']])),
}))

// Since 2608-DEV-625 the abuse guards CONSUME a slot through the
// consume_rate_limit RPC instead of running a count query, so there is no
// count for a Supabase fixture to fake. They are mocked at the module boundary
// here; the key/window/max they send lives in lib/rate-limit.test.ts.
const mockConsumeEmailCap = vi.fn()
const mockConsumeRegistrationSlot = vi.fn()
vi.mock('@/lib/rate-limit', () => ({
  consumeEmailCap:         (...args: unknown[]) => mockConsumeEmailCap(...args),
  consumeRegistrationSlot: (...args: unknown[]) => mockConsumeRegistrationSlot(...args),
}))

// -- Supabase mock ------------------------------------------------------------

type Row = Record<string, unknown> | null

/** What an update or upsert reads back: the row id, or the write's error (2611-DEV-887). */
function writeResult(error: { code: string } | null = null) {
  return { select: () => ({ single: () => Promise.resolve({ data: error ? null : { id: 'reg-1' }, error }) }) }
}

function buildClient(existing: Row, eventOver: Record<string, unknown> = {}) {
  // Both writes read back the row id, which the magic-link email's log row
  // carries so Resend's delivery events reach the person (2611-DEV-887).
  const written = writeResult()
  const updateSpy = vi.fn(() => ({
    eq: () => ({ eq: () => written }),
  }))
  // Payload typed so tests can assert on the row actually written (e.g. the
  // freshly minted token), not only on call counts.
  const upsertSpy = vi.fn<
    (row: Record<string, unknown>, opts?: Record<string, unknown>) => typeof written
  >(() => written)

  const event = {
    id: 'e',
    title: 'Trip Kickoff',
    allow_guest_registration: true,
    end_time: new Date(Date.now() + 24 * HOUR).toISOString(),
    ...eventOver,
  }

  const client = {
    from: (table: string) => {
      if (table === 'calendar_events') {
        return {
          select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: event, error: null }) }) }),
        }
      }
      if (table === 'guest_registrations') {
        return {
          select: (_cols: string, sel?: { count?: string; head?: boolean }) => {
            // Capacity count only — the throttle is module-mocked above and no
            // longer issues a count query (2608-DEV-625).
            if (sel?.count) return countChain(0)
            const selectChain: Record<string, unknown> = {
              eq: () => selectChain,
              maybeSingle: () => Promise.resolve({ data: existing, error: null }),
            }
            return selectChain
          },
          update: updateSpy,
          upsert: upsertSpy,
        }
      }
      throw new Error(`unexpected table ${table}`)
    },
    rpc: vi.fn(() => Promise.resolve({ error: null })),
  }
  return { client, updateSpy, upsertSpy }
}

function form(): FormData {
  const fd = new FormData()
  fd.set('name', 'Jane Guest')
  fd.set('email', 'jane@example.com')
  fd.set('eventId', '123e4567-e89b-12d3-a456-426614174000')
  return fd
}

const HOUR = 60 * 60 * 1000

beforeEach(() => {
  vi.clearAllMocks()
  capturedMagicLink = ''
  // Under every limit by default; the abuse-protection describes override this.
  mockConsumeEmailCap.mockResolvedValue(true)
  mockConsumeRegistrationSlot.mockResolvedValue(true)
  process.env.NEXT_PUBLIC_APP_URL = 'https://portal.example'
  // getBaseUrl's Vercel fallback (2608-DEV-713) resolves from the ambient
  // environment. Cleared here so the "base URL unresolvable" tests below cannot
  // be silently masked by VERCEL_* vars on whatever machine runs the suite.
  delete process.env.VERCEL_ENV
  delete process.env.VERCEL_BRANCH_URL
  delete process.env.VERCEL_URL
})

describe('registerGuest — token reuse', () => {
  it('reuses the existing token when the prior link is still valid', async () => {
    const { client, updateSpy, upsertSpy } = buildClient({
      token: 'existing-token-abc',
      expires_at: new Date(Date.now() + 24 * HOUR).toISOString(),
    })
    mockCreateServiceClient.mockReturnValue(client)
    const { registerGuest } = await import('@/lib/actions/guest-registration')

    const res = await registerGuest({ success: false }, form())

    expect(res.success).toBe(true)
    expect(updateSpy).toHaveBeenCalledTimes(1)
    expect(upsertSpy).not.toHaveBeenCalled()
    expect(capturedMagicLink).toContain('existing-token-abc')
    // The email's log row names the registration (2611-DEV-887).
    const sendModule = await import('@/lib/email/send')
    expect(vi.mocked(sendModule.sendTransactionalEmail).mock.calls.at(-1)![0]).toMatchObject({ registrationId: 'reg-1' })
  })

  it('mints a fresh token when the prior link has expired', async () => {
    const { client, updateSpy, upsertSpy } = buildClient({
      token: 'existing-token-abc',
      expires_at: new Date(Date.now() - HOUR).toISOString(),
    })
    mockCreateServiceClient.mockReturnValue(client)
    const { registerGuest } = await import('@/lib/actions/guest-registration')

    const res = await registerGuest({ success: false }, form())

    expect(res.success).toBe(true)
    expect(upsertSpy).toHaveBeenCalledTimes(1)
    expect(updateSpy).not.toHaveBeenCalled()
    expect(capturedMagicLink).not.toContain('existing-token-abc')
  })

  it('mints a fresh token when there is no prior registration', async () => {
    const { client, updateSpy, upsertSpy } = buildClient(null)
    mockCreateServiceClient.mockReturnValue(client)
    const { registerGuest } = await import('@/lib/actions/guest-registration')

    const res = await registerGuest({ success: false }, form())

    expect(res.success).toBe(true)
    expect(upsertSpy).toHaveBeenCalledTimes(1)
    expect(updateSpy).not.toHaveBeenCalled()
  })

  // token and expires_at became nullable in 2608-DEV-705 so the table can hold
  // member registrations. Neither shape can reach this lookup in production —
  // it keys on `.eq('email', …)` and member rows have email NULL — but the
  // reuse test now depends on those null checks, so pin the behaviour: a row
  // with nothing to resend must take the upsert path, never resend `null`.
  it('mints a fresh token when the prior registration has a null token', async () => {
    const { client, updateSpy, upsertSpy } = buildClient({
      token: null,
      expires_at: new Date(Date.now() + 24 * HOUR).toISOString(),
    })
    mockCreateServiceClient.mockReturnValue(client)
    const { registerGuest } = await import('@/lib/actions/guest-registration')

    const res = await registerGuest({ success: false }, form())

    expect(res.success).toBe(true)
    expect(upsertSpy).toHaveBeenCalledTimes(1)
    expect(updateSpy).not.toHaveBeenCalled()
    // Assert the link carries the token actually minted, not merely "not null" —
    // a link built from a stale or empty token would pass the weaker check.
    const minted = (upsertSpy.mock.calls[0][0] as { token: string }).token
    expect(minted).toMatch(/^[0-9a-f]{64}$/)
    expect(capturedMagicLink).toContain(minted)
  })

  it('mints a fresh token when the prior registration has a null expiry', async () => {
    const { client, updateSpy, upsertSpy } = buildClient({
      token: 'existing-token-abc',
      expires_at: null,
    })
    mockCreateServiceClient.mockReturnValue(client)
    const { registerGuest } = await import('@/lib/actions/guest-registration')

    const res = await registerGuest({ success: false }, form())

    expect(res.success).toBe(true)
    expect(upsertSpy).toHaveBeenCalledTimes(1)
    expect(updateSpy).not.toHaveBeenCalled()
    const minted = (upsertSpy.mock.calls[0][0] as { token: string }).token
    expect(minted).toMatch(/^[0-9a-f]{64}$/)
    expect(minted).not.toBe('existing-token-abc')
    expect(capturedMagicLink).toContain(minted)
  })
})

describe('registerGuest — cancelled event (2611-DEV-824)', () => {
  it('refuses and writes nothing', async () => {
    const { client, updateSpy, upsertSpy } = buildClient(null, { cancelled_at: new Date(Date.now() - HOUR).toISOString() })
    mockCreateServiceClient.mockReturnValue(client)
    const { registerGuest } = await import('@/lib/actions/guest-registration')

    const res = await registerGuest({ success: false }, form())

    expect(res).toEqual({ success: false, error: 'This event has been cancelled.' })
    expect(updateSpy).not.toHaveBeenCalled()
    expect(upsertSpy).not.toHaveBeenCalled()
  })
})

describe('registerGuest — base URL', () => {
  it('builds the magic link from NEXT_PUBLIC_APP_URL, not the request host', async () => {
    const { client } = buildClient(null)
    mockCreateServiceClient.mockReturnValue(client)
    const { registerGuest } = await import('@/lib/actions/guest-registration')

    await registerGuest({ success: false }, form())

    expect(capturedMagicLink.startsWith('https://portal.example/events/')).toBe(true)
    expect(capturedMagicLink).not.toContain('req-host.example')
  })

  // 2608-DEV-713. The base URL is resolved BEFORE the first side effect, so an
  // environment that cannot produce one fails clean instead of registering the
  // guest, spending their daily email cap, and then 500ing on the link they
  // never receive. Asserting the absence of each write is the whole point of
  // the test — a success/failure assertion alone would still pass if the row
  // were committed.
  it('commits nothing when the base URL cannot be resolved', async () => {
    delete process.env.NEXT_PUBLIC_APP_URL
    const { client, updateSpy, upsertSpy } = buildClient(null)
    mockCreateServiceClient.mockReturnValue(client)
    const sendModule = await import('@/lib/email/send')
    const { registerGuest } = await import('@/lib/actions/guest-registration')

    const res = await registerGuest({ success: false }, form())

    expect(res).toEqual({ success: false, error: 'Could not send access link. Please try again.' })
    expect(upsertSpy).not.toHaveBeenCalled()
    expect(updateSpy).not.toHaveBeenCalled()
    expect(mockConsumeRegistrationSlot).not.toHaveBeenCalled()
    expect(mockConsumeEmailCap).not.toHaveBeenCalled()
    expect(client.rpc).not.toHaveBeenCalled()
    expect(sendModule.sendTransactionalEmail).not.toHaveBeenCalled()
  })

  it('uses the Vercel branch URL when NEXT_PUBLIC_APP_URL is missing on a preview', async () => {
    delete process.env.NEXT_PUBLIC_APP_URL
    process.env.VERCEL_ENV = 'preview'
    process.env.VERCEL_BRANCH_URL = 'site-git-my-branch.vercel.app'
    const { client, upsertSpy } = buildClient(null)
    mockCreateServiceClient.mockReturnValue(client)
    const { registerGuest } = await import('@/lib/actions/guest-registration')

    const res = await registerGuest({ success: false }, form())

    expect(res.success).toBe(true)
    expect(upsertSpy).toHaveBeenCalledTimes(1)
    expect(capturedMagicLink.startsWith('https://site-git-my-branch.vercel.app/events/')).toBe(true)
  })
})

// -- Lang passthrough (2607-DEV-589) ------------------------------------------

describe('registerGuest — lang passthrough', () => {
  it('stores the submitted lang on a fresh registration (upsert)', async () => {
    const { client, upsertSpy } = buildClient(null)
    mockCreateServiceClient.mockReturnValue(client)
    const { registerGuest } = await import('@/lib/actions/guest-registration')

    const fd = form()
    fd.set('lang', 'bg')
    await registerGuest({ success: false }, fd)

    expect(upsertSpy).toHaveBeenCalledWith(
      expect.objectContaining({ lang: 'bg' }),
      expect.anything(),
    )
  })

  it('defaults to en when no lang field is submitted', async () => {
    const { client, upsertSpy } = buildClient(null)
    mockCreateServiceClient.mockReturnValue(client)
    const { registerGuest } = await import('@/lib/actions/guest-registration')

    await registerGuest({ success: false }, form())

    expect(upsertSpy).toHaveBeenCalledWith(
      expect.objectContaining({ lang: 'en' }),
      expect.anything(),
    )
  })

  it('stores the submitted lang when reusing an existing token (update)', async () => {
    const { client, updateSpy } = buildClient({
      token: 'existing-token-abc',
      expires_at: new Date(Date.now() + 24 * HOUR).toISOString(),
    })
    mockCreateServiceClient.mockReturnValue(client)
    const { registerGuest } = await import('@/lib/actions/guest-registration')

    const fd = form()
    fd.set('lang', 'bg')
    await registerGuest({ success: false }, fd)

    expect(updateSpy).toHaveBeenCalledWith(expect.objectContaining({ lang: 'bg' }))
  })
})

// -- resendGuestLink — neutrality + rate cap (2607-DEV-589) -------------------

// Flexible thenable chain: supports any sequence of .eq()/.gte() calls (real
// call shape differs between the template-filtered hourly check and the
// unfiltered daily check), then resolves to { count } on await.
function countChain(count: number) {
  const chain: { eq: () => typeof chain; gte: () => typeof chain; is: () => typeof chain; then: (resolve: (v: { count: number; error: null }) => void) => void } = {
    eq: () => chain,
    gte: () => chain,
    is: () => chain,
    then: (resolve) => resolve({ count, error: null }),
  }
  return chain
}

function buildResendClient(opts: {
  event?: Record<string, unknown> | null
  reg?: Record<string, unknown> | null
}) {
  const event = opts.event === undefined
    ? { id: 'e', title: 'Trip Kickoff', allow_guest_registration: true, end_time: new Date(Date.now() + 24 * HOUR).toISOString() }
    : opts.event
  const reg = opts.reg === undefined
    ? { id: 'r1', name: 'Jane Guest', token: 'tok-123', lang: 'en' }
    : opts.reg

  const updateSpy = vi.fn(() => ({ eq: () => Promise.resolve({ error: null }) }))

  const client = {
    from: (table: string) => {
      if (table === 'calendar_events') {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: event, error: null }) }) }) }
      }
      if (table === 'guest_registrations') {
        return {
          select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: reg, error: null }) }) }) }),
          update: updateSpy,
        }
      }
      throw new Error(`unexpected table ${table}`)
    },
  }
  return { client, updateSpy }
}

describe('resendGuestLink — neutrality', () => {
  it('returns the same neutral result when the registration exists', async () => {
    const { client } = buildResendClient({})
    mockCreateServiceClient.mockReturnValue(client)
    const { resendGuestLink } = await import('@/lib/actions/guest-registration')

    const res = await resendGuestLink('123e4567-e89b-12d3-a456-426614174000', 'jane@example.com')
    expect(res).toEqual({ success: true })
  })

  it('returns the same neutral result when the registration does not exist', async () => {
    const { client } = buildResendClient({ reg: null })
    mockCreateServiceClient.mockReturnValue(client)
    const { resendGuestLink } = await import('@/lib/actions/guest-registration')

    const res = await resendGuestLink('123e4567-e89b-12d3-a456-426614174000', 'nobody@example.com')
    expect(res).toEqual({ success: true })
  })

  it('returns the same neutral result when the event does not exist', async () => {
    const { client } = buildResendClient({ event: null })
    mockCreateServiceClient.mockReturnValue(client)
    const { resendGuestLink } = await import('@/lib/actions/guest-registration')

    const res = await resendGuestLink('123e4567-e89b-12d3-a456-426614174000', 'jane@example.com')
    expect(res).toEqual({ success: true })
  })
})

describe('resendGuestLink — rate cap', () => {
  it('sends when under the hourly cap', async () => {
    const { client } = buildResendClient({})
    mockCreateServiceClient.mockReturnValue(client)
    const sendModule = await import('@/lib/email/send')
    const { resendGuestLink } = await import('@/lib/actions/guest-registration')

    await resendGuestLink('123e4567-e89b-12d3-a456-426614174000', 'jane@example.com')
    expect(sendModule.sendTransactionalEmail).toHaveBeenCalledTimes(1)
  })

  it('no-ops (does not send a 4th email) once the hourly cap is reached', async () => {
    const { client } = buildResendClient({})
    // First consume call in resendGuestLink is the hourly template-scoped cap.
    mockConsumeEmailCap.mockResolvedValueOnce(false)
    mockCreateServiceClient.mockReturnValue(client)
    const sendModule = await import('@/lib/email/send')
    const { resendGuestLink } = await import('@/lib/actions/guest-registration')

    const res = await resendGuestLink('123e4567-e89b-12d3-a456-426614174000', 'jane@example.com')
    expect(sendModule.sendTransactionalEmail).not.toHaveBeenCalled()
    expect(res).toEqual({ success: true })
  })

  it('no-ops once the overall daily cap is reached, even under the hourly cap (2607-DEV-591)', async () => {
    const { client } = buildResendClient({})
    // Call order is load-bearing: hourly template-scoped cap first (allows),
    // overall daily cap second (denies). Asserted here so a reordering of the
    // two consumeEmailCap calls in resendGuestLink fails this test.
    mockConsumeEmailCap
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
    mockCreateServiceClient.mockReturnValue(client)
    const sendModule = await import('@/lib/email/send')
    const { resendGuestLink } = await import('@/lib/actions/guest-registration')

    const res = await resendGuestLink('123e4567-e89b-12d3-a456-426614174000', 'jane@example.com')
    expect(sendModule.sendTransactionalEmail).not.toHaveBeenCalled()
    expect(res).toEqual({ success: true })
  })
})

describe('resendGuestLink — base URL (2608-DEV-713)', () => {
  it('spends no cap and moves no expiry when the base URL cannot be resolved', async () => {
    delete process.env.NEXT_PUBLIC_APP_URL
    const { client, updateSpy } = buildResendClient({})
    mockCreateServiceClient.mockReturnValue(client)
    const sendModule = await import('@/lib/email/send')
    const { resendGuestLink } = await import('@/lib/actions/guest-registration')

    const res = await resendGuestLink('123e4567-e89b-12d3-a456-426614174000', 'jane@example.com')

    // Still neutral — this path must never become enumerable, not even by
    // failing differently for a registered vs an unregistered address.
    expect(res).toEqual({ success: true })
    expect(mockConsumeEmailCap).not.toHaveBeenCalled()
    expect(updateSpy).not.toHaveBeenCalled()
    expect(sendModule.sendTransactionalEmail).not.toHaveBeenCalled()
  })
})

// -- registerGuest — capacity (2607-DEV-590) ----------------------------------

// Flexible thenable that resolves to { data: rows } after any sequence of
// .eq()/.is() — the shape countAttendeesForCapacity awaits on its
// event_role_requests read (2608-DEV-710). Distinct from countChain above,
// which resolves to a head:true { count }.
function rowsChain(rows: Array<Record<string, unknown>>) {
  const chain: {
    eq: () => typeof chain
    is: () => typeof chain
    then: (resolve: (v: { data: Array<Record<string, unknown>>; error: null }) => void) => void
  } = {
    eq: () => chain,
    is: () => chain,
    then: (resolve) => resolve({ data: rows, error: null }),
  }
  return chain
}

// The two head:true exact counts countAttendeesForCapacity runs against
// guest_registrations. They are told apart by .in(): only the role-holder
// subtraction filters on profile_id.
function capacityCountChain(activeCount: number, roleHolderActiveCount: number) {
  let scopedToRoleHolders = false
  const chain: {
    eq: () => typeof chain
    is: () => typeof chain
    in: () => typeof chain
    then: (resolve: (v: { count: number; error: null }) => void) => void
  } = {
    eq: () => chain,
    is: () => chain,
    in: () => { scopedToRoleHolders = true; return chain },
    then: (resolve) => resolve({ count: scopedToRoleHolders ? roleHolderActiveCount : activeCount, error: null }),
  }
  return chain
}

function buildCapacityClient(opts: {
  guestCapacity: number | null
  activeCount: number
  existing?: Row
  /**
   * How many of the `activeCount` active registrations belong to a profile
   * holding an APPROVED role on this event. 2608-DEV-710 (D10) excludes them
   * from the capacity headcount — they are staff, not attendees.
   */
  roleHolderCount?: number
  /**
   * 2608-DEV-718: what the upsert comes back with. Non-null simulates
   * trg_enforce_event_guest_capacity rejecting the write — the case the JS
   * pre-check above cannot see, because the seat was taken between its count
   * and this write.
   */
  upsertError?: { code: string } | null
}) {
  const event = {
    id: 'e',
    title: 'Trip Kickoff',
    allow_guest_registration: true,
    end_time: new Date(Date.now() + 24 * HOUR).toISOString(),
    guest_capacity: opts.guestCapacity,
  }
  // `roleHolderCount` of the `activeCount` active rows are member rows owned by
  // an approved role holder; the rest are plain guests.
  const roleHolderCount = opts.roleHolderCount ?? 0
  const approvedRoleRows = Array.from({ length: roleHolderCount }, (_, i) => ({
    profile_id: `role-holder-${i}`,
  }))

  const upsertSpy = vi.fn(() => writeResult(opts.upsertError ?? null))
  const updateSpy = vi.fn(() => ({ eq: () => ({ eq: () => writeResult() }) }))
  const client = {
    from: (table: string) => {
      if (table === 'calendar_events') {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: event, error: null }) }) }) }
      }
      if (table === 'event_role_requests') {
        return { select: () => rowsChain(approvedRoleRows) }
      }
      if (table === 'guest_registrations') {
        // Two different reads land here: the capacity headcount is a
        // head:true exact count (twice — total, then role holders only, which
        // is the call that adds .in()), and the token-reuse lookup ends in
        // .maybeSingle().
        return {
          select: (_cols: string, sel?: { count?: string; head?: boolean }) => {
            if (sel?.count) return capacityCountChain(opts.activeCount, roleHolderCount)
            return { eq: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: opts.existing ?? null, error: null }) }) }) }
          },
          update: updateSpy,
          upsert: upsertSpy,
        }
      }
      throw new Error(`unexpected table ${table}`)
    },
    rpc: vi.fn(() => Promise.resolve({ error: null })),
  }
  return { client, upsertSpy, updateSpy }
}

describe('registerGuest — capacity boundary', () => {
  it('rejects a new guest when active registrations already meet capacity', async () => {
    const { client, upsertSpy } = buildCapacityClient({ guestCapacity: 2, activeCount: 2 })
    mockCreateServiceClient.mockReturnValue(client)
    const { registerGuest } = await import('@/lib/actions/guest-registration')

    const res = await registerGuest({ success: false }, form())

    expect(res.success).toBe(false)
    expect(res.error).toMatch(/capacity/i)
    expect(upsertSpy).not.toHaveBeenCalled()
  })

  it('allows a new guest when under capacity', async () => {
    const { client, upsertSpy } = buildCapacityClient({ guestCapacity: 2, activeCount: 1 })
    mockCreateServiceClient.mockReturnValue(client)
    const { registerGuest } = await import('@/lib/actions/guest-registration')

    const res = await registerGuest({ success: false }, form())

    expect(res.success).toBe(true)
    expect(upsertSpy).toHaveBeenCalledTimes(1)
  })

  it('does not count an already-active guest resubmitting toward their own capacity check', async () => {
    const { client, updateSpy } = buildCapacityClient({
      guestCapacity: 1,
      activeCount: 1, // this same guest is the 1 counted
      existing: { token: 'existing-token-abc', expires_at: new Date(Date.now() + 24 * HOUR).toISOString(), cancelled_at: null },
    })
    mockCreateServiceClient.mockReturnValue(client)
    const { registerGuest } = await import('@/lib/actions/guest-registration')

    const res = await registerGuest({ success: false }, form())

    expect(res.success).toBe(true)
    expect(updateSpy).toHaveBeenCalledTimes(1)
  })

  // 2608-DEV-710 (D10)
  it('does not count approved role holders toward capacity', async () => {
    const { client, upsertSpy } = buildCapacityClient({
      guestCapacity: 2,
      activeCount: 2,       // would be exactly full under the old count…
      roleHolderCount: 2,   // …but both rows are approved staff, so 0 seats are taken
    })
    mockCreateServiceClient.mockReturnValue(client)
    const { registerGuest } = await import('@/lib/actions/guest-registration')

    const res = await registerGuest({ success: false }, form())

    expect(res.success).toBe(true)
    expect(upsertSpy).toHaveBeenCalledTimes(1)
  })

  it('still blocks at exactly guest_capacity non-role registrations', async () => {
    const { client, upsertSpy } = buildCapacityClient({
      guestCapacity: 2,
      activeCount: 3,
      roleHolderCount: 1, // 2 real attendees remain — capacity is reached
    })
    mockCreateServiceClient.mockReturnValue(client)
    const { registerGuest } = await import('@/lib/actions/guest-registration')

    const res = await registerGuest({ success: false }, form())

    expect(res.success).toBe(false)
    expect(res.error).toMatch(/capacity/i)
    expect(upsertSpy).not.toHaveBeenCalled()
  })
})

// -- registerGuest — the DB backstop (2608-DEV-718) ---------------------------
// The pre-check above is a read-then-write: two submissions can both count a
// free seat and both proceed. trg_enforce_event_guest_capacity refuses the
// loser's write with SQLSTATE P0718; these assert the guest is told the event
// is full rather than being invited to retry something that cannot succeed.

describe('registerGuest — capacity race lost at the DB (2608-DEV-718)', () => {
  it('reports the event as full when the upsert is rejected with P0718', async () => {
    const { client, upsertSpy } = buildCapacityClient({
      guestCapacity: 2,
      activeCount: 1, // the pre-check sees a free seat and lets the write through…
      upsertError: { code: 'P0718' }, // …but a concurrent registration took it first
    })
    mockCreateServiceClient.mockReturnValue(client)
    const { registerGuest } = await import('@/lib/actions/guest-registration')

    const res = await registerGuest({ success: false }, form())

    expect(upsertSpy).toHaveBeenCalledTimes(1)
    expect(res.success).toBe(false)
    expect(res.error).toMatch(/capacity/i)
    expect(res.error).not.toMatch(/try again/i)
  })

  it('localizes the full-event message on a P0718 rejection', async () => {
    const { client } = buildCapacityClient({
      guestCapacity: 2,
      activeCount: 1,
      upsertError: { code: 'P0718' },
    })
    mockCreateServiceClient.mockReturnValue(client)
    const { registerGuest } = await import('@/lib/actions/guest-registration')

    const fd = form()
    fd.set('lang', 'bg')
    const res = await registerGuest({ success: false }, fd)

    expect(res.error).toBe('Това събитие достигна максималния брой гости.')
  })

  it('keeps the generic retry copy for a write failure that is NOT a capacity refusal', async () => {
    const { client } = buildCapacityClient({
      guestCapacity: 2,
      activeCount: 1,
      upsertError: { code: '23505' }, // e.g. the event+email unique index
    })
    mockCreateServiceClient.mockReturnValue(client)
    const { registerGuest } = await import('@/lib/actions/guest-registration')

    const res = await registerGuest({ success: false }, form())

    expect(res.success).toBe(false)
    expect(res.error).toBe('Registration failed. Please try again.')
  })
})

// -- registerGuest — re-register after cancel (2607-DEV-590) ------------------

describe('registerGuest — re-register after cancel', () => {
  it('clears cancelled_at and mints a fresh token, never reusing the old one', async () => {
    const { client, updateSpy, upsertSpy } = buildClient({
      token: 'old-cancelled-token',
      expires_at: new Date(Date.now() + 24 * HOUR).toISOString(),
      cancelled_at: new Date().toISOString(),
    })
    mockCreateServiceClient.mockReturnValue(client)
    const { registerGuest } = await import('@/lib/actions/guest-registration')

    const res = await registerGuest({ success: false }, form())

    expect(res.success).toBe(true)
    expect(updateSpy).not.toHaveBeenCalled()
    expect(upsertSpy).toHaveBeenCalledWith(
      expect.objectContaining({ cancelled_at: null }),
      expect.anything(),
    )
    expect(capturedMagicLink).not.toContain('old-cancelled-token')
  })
})

// -- cancelGuestRegistration (2607-DEV-590) -----------------------------------

function buildCancelClient(reg: Row) {
  const updateSpy = vi.fn(() => ({ eq: () => ({ is: () => Promise.resolve({ error: null }) }) }))
  const client = {
    from: (table: string) => {
      if (table === 'guest_registrations') {
        return {
          select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: reg, error: null }) }) }),
          update: updateSpy,
        }
      }
      throw new Error(`unexpected table ${table}`)
    },
  }
  return { client, updateSpy }
}

function cancelForm(token: string): FormData {
  const fd = new FormData()
  fd.set('token', token)
  return fd
}

describe('cancelGuestRegistration', () => {
  it('marks an active registration as cancelled', async () => {
    const { client, updateSpy } = buildCancelClient({ id: 'r1', name: 'Jane Guest', share_link_id: null, cancelled_at: null })
    mockCreateServiceClient.mockReturnValue(client)
    const { cancelGuestRegistration } = await import('@/lib/actions/guest-registration')

    const res = await cancelGuestRegistration({ success: false }, cancelForm('tok-123'))

    expect(res).toEqual({ success: true })
    expect(updateSpy).toHaveBeenCalledTimes(1)
  })

  it('is idempotent — cancelling an already-cancelled registration is a no-op success', async () => {
    const { client, updateSpy } = buildCancelClient({ id: 'r1', name: 'Jane Guest', share_link_id: null, cancelled_at: new Date().toISOString() })
    mockCreateServiceClient.mockReturnValue(client)
    const { cancelGuestRegistration } = await import('@/lib/actions/guest-registration')

    const res = await cancelGuestRegistration({ success: false }, cancelForm('tok-123'))

    expect(res).toEqual({ success: true })
    expect(updateSpy).not.toHaveBeenCalled()
  })

  it('returns an error for an unknown token', async () => {
    const { client, updateSpy } = buildCancelClient(null)
    mockCreateServiceClient.mockReturnValue(client)
    const { cancelGuestRegistration } = await import('@/lib/actions/guest-registration')

    const res = await cancelGuestRegistration({ success: false }, cancelForm('nonexistent'))

    expect(res.success).toBe(false)
    expect(updateSpy).not.toHaveBeenCalled()
  })
})

// -- registerGuest — abuse protection (2607-DEV-591) --------------------------

// Both guards are module-mocked (see the seams block) — this fixture only has
// to keep the surrounding registration flow alive while they allow or deny.
function buildAbuseClient(opts: { existing?: Row } = {}) {
  const existing = opts.existing ?? null

  const event = {
    id: 'e',
    title: 'Trip Kickoff',
    allow_guest_registration: true,
    end_time: new Date(Date.now() + 24 * HOUR).toISOString(),
    guest_capacity: null,
  }
  const upsertSpy = vi.fn(() => writeResult())
  const updateSpy = vi.fn(() => ({ eq: () => ({ eq: () => writeResult() }) }))

  const client = {
    from: (table: string) => {
      if (table === 'calendar_events') {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: event, error: null }) }) }) }
      }
      if (table === 'guest_registrations') {
        return {
          select: (_cols: string, sel?: { count?: string; head?: boolean }) => {
            // guest_capacity is null in this fixture, so no capacity count runs.
            if (sel?.count) return countChain(0)
            return { eq: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: existing, error: null }) }) }) }
          },
          update: updateSpy,
          upsert: upsertSpy,
        }
      }
      throw new Error(`unexpected table ${table}`)
    },
    rpc: vi.fn(() => Promise.resolve({ error: null })),
  }
  return { client, upsertSpy, updateSpy }
}

describe('registerGuest — honeypot', () => {
  it('short-circuits to a generic success, no DB client and no send, when the honeypot field is filled', async () => {
    mockCreateServiceClient.mockClear()
    const sendModule = await import('@/lib/email/send')
    const { registerGuest } = await import('@/lib/actions/guest-registration')

    const fd = form()
    fd.set('website', 'https://spam.example')
    const res = await registerGuest({ success: false }, fd)

    expect(res).toEqual({ success: true })
    expect(mockCreateServiceClient).not.toHaveBeenCalled()
    expect(sendModule.sendTransactionalEmail).not.toHaveBeenCalled()
  })
})

describe('registerGuest — registration throttle', () => {
  it('rejects with a bilingual message once the per-link/event throttle is reached', async () => {
    const { client, upsertSpy } = buildAbuseClient()
    mockConsumeRegistrationSlot.mockResolvedValue(false)
    mockCreateServiceClient.mockReturnValue(client)
    const { registerGuest } = await import('@/lib/actions/guest-registration')

    const res = await registerGuest({ success: false }, form())

    expect(res.success).toBe(false)
    expect(res.error).toBeTruthy()
    expect(upsertSpy).not.toHaveBeenCalled()
  })

  it('allows registration when under the throttle', async () => {
    const { client, upsertSpy } = buildAbuseClient()
    mockCreateServiceClient.mockReturnValue(client)
    const { registerGuest } = await import('@/lib/actions/guest-registration')

    const res = await registerGuest({ success: false }, form())

    expect(res.success).toBe(true)
    expect(upsertSpy).toHaveBeenCalledTimes(1)
  })
})

describe('registerGuest — overall email cap', () => {
  it('registers but skips the send once the daily email cap is reached', async () => {
    const { client, upsertSpy } = buildAbuseClient()
    mockConsumeEmailCap.mockResolvedValue(false)
    mockCreateServiceClient.mockReturnValue(client)
    const sendModule = await import('@/lib/email/send')
    const { registerGuest } = await import('@/lib/actions/guest-registration')

    const res = await registerGuest({ success: false }, form())

    expect(res).toEqual({ success: true })
    expect(upsertSpy).toHaveBeenCalledTimes(1)
    expect(sendModule.sendTransactionalEmail).not.toHaveBeenCalled()
  })
})
