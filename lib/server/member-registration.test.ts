import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { createServiceClient } from '@/lib/supabase/service'
import type { TicketFlow } from '@/lib/server/tickets/flow'
import { attendEvent, cancelMemberRegistration } from './member-registration'

// 2612-DEV-926: a member's one tap is a free ticket registration. The
// registration itself (placeFree) is tested with the tickets action; here: who
// may tap, which mode and address are used, and how failures map to codes.

const h = vi.hoisted(() => ({
  flow: null as unknown,
  placeFree: vi.fn(),
  resolveShareLink: vi.fn(),
  revokeAdmission: vi.fn(),
  notifyCancel: vi.fn(),
  rows: [] as Record<string, unknown>[],
  updates: [] as Record<string, unknown>[],
}))

vi.mock('@/lib/server/tickets/flow', async (orig) => ({
  ...(await orig<typeof import('@/lib/server/tickets/flow')>()),
  getTicketFlow: async () => h.flow,
}))
vi.mock('@/lib/server/tickets/free-registration', () => ({ placeFree: h.placeFree }))
vi.mock('@/lib/server/tickets/share', () => ({ resolveShareLink: h.resolveShareLink }))
vi.mock('@/lib/server/tickets/admin', () => ({ revokeAdmission: h.revokeAdmission }))
vi.mock('@/lib/server/zoom/port', () => ({ createZoomPort: () => ({}) }))
vi.mock('@/lib/notifications/share-events', () => ({ notifySharerOfCancellation: h.notifyCancel }))

const EV = '11111111-1111-4111-8111-111111111111'
const ME = '22222222-2222-4222-8222-222222222222'
const A1 = '33333333-3333-4333-8333-333333333333'
const hours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString()

function flow(patch: Partial<TicketFlow['event']> = {}, kind: TicketFlow['kind'] = 'free'): TicketFlow {
  return {
    kind,
    event: { id: EV, title: 'Evening', start_time: hours(2), end_time: hours(4), cancelled: false, modes: ['online'], ...patch },
  } as TicketFlow
}

/** Enough of the service client for the cancel query and the waitlisted update. */
function client() {
  const chain = {
    select: () => chain,
    eq: () => chain,
    update: (values: Record<string, unknown>) => {
      h.updates.push(values)
      return chain
    },
    then: (resolve: (v: unknown) => void) => resolve({ data: h.rows, error: null }),
  }
  return { from: () => chain } as unknown as ReturnType<typeof createServiceClient>
}

const params = { eventId: EV, profileId: ME, profileRole: 'member', profileName: 'Ann Lee', email: 'ann@example.com' }

beforeEach(() => {
  vi.clearAllMocks()
  h.flow = flow()
  h.rows = []
  h.updates = []
  h.resolveShareLink.mockResolvedValue(null)
  h.placeFree.mockResolvedValue({ ok: true, admissionId: A1, ready: true, mode: 'online' })
})

describe('attendEvent', () => {
  it('registers the member as themself, online first, with their address', async () => {
    expect(await attendEvent(client(), params)).toEqual({ success: true, admissionId: A1, mode: 'online', ready: true, emailed: true })
    expect(h.placeFree).toHaveBeenCalledWith(expect.anything(), {
      eventId: EV, name: 'Ann Lee', email: 'ann@example.com', profileId: ME, mode: null, shareLinkId: null, kind: 'register',
    })
  })

  it('passes a resolved share link on', async () => {
    h.resolveShareLink.mockResolvedValue('link-1')
    await attendEvent(client(), { ...params, shareToken: 'tokenTOKENtoken123' })
    expect(h.resolveShareLink).toHaveBeenCalledWith(expect.anything(), EV, 'tokenTOKENtoken123')
    expect(h.placeFree.mock.calls[0][1].shareLinkId).toBe('link-1')
  })

  it('without an address takes a room place when there is one', async () => {
    h.flow = flow({ modes: ['online', 'in_person'] })
    h.placeFree.mockResolvedValue({ ok: true, admissionId: A1, ready: true, mode: 'in_person' })
    expect(await attendEvent(client(), { ...params, email: null })).toMatchObject({ success: true, mode: 'in_person', emailed: false })
    expect(h.placeFree.mock.calls[0][1]).toMatchObject({ email: null, mode: 'in_person' })
  })

  it('without an address refuses an online-only event', async () => {
    expect(await attendEvent(client(), { ...params, email: null })).toMatchObject({ success: false, code: 'no_email' })
    expect(h.placeFree).not.toHaveBeenCalled()
  })

  it('does not promise an email while the place waits for Zoom', async () => {
    h.placeFree.mockResolvedValue({ ok: true, admissionId: A1, ready: false, mode: 'online' })
    expect(await attendEvent(client(), params)).toMatchObject({ success: true, ready: false, emailed: false })
  })

  it.each([
    ['a guest', () => undefined, { ...params, profileRole: 'guest' }, 'guest_role'],
    ['an unknown event', () => { h.flow = null }, params, 'not_found'],
    ['a cancelled event', () => { h.flow = flow({ cancelled: true }) }, params, 'event_cancelled'],
    ['a paid event', () => { h.flow = flow({}, 'code') }, params, 'not_open'],
    ['an event that has ended', () => { h.flow = flow({ start_time: hours(-4), end_time: hours(-2) }) }, params, 'event_ended'],
  ])('refuses %s and writes nothing', async (_label, setup, p, code) => {
    setup()
    expect(await attendEvent(client(), p)).toMatchObject({ success: false, code })
    expect(h.placeFree).not.toHaveBeenCalled()
  })

  it.each([
    ['full', 'event_full'],
    ['cancelled', 'event_cancelled'],
    ['outside_window', 'event_ended'],
    ['not_ticketed', 'not_open'],
    ['failed', 'write_failed'],
  ])('maps the registration code %s to %s', async (from, to) => {
    h.placeFree.mockResolvedValue({ ok: false, code: from })
    expect(await attendEvent(client(), params)).toMatchObject({ success: false, code: to })
  })
})

describe('cancelMemberRegistration', () => {
  it('errors when the member has no registration for the event', async () => {
    expect(await cancelMemberRegistration(client(), { eventId: EV, profileId: ME })).toEqual({ success: false, error: 'Not registered for this event.' })
  })

  it('revokes a live place, cancelling it in Zoom, and tells the sharer', async () => {
    h.rows = [{ id: A1, status: 'active', attendee_name: 'Ann Lee', share_link_id: 'link-1' }]
    expect(await cancelMemberRegistration(client(), { eventId: EV, profileId: ME })).toEqual({ success: true })
    expect(h.revokeAdmission).toHaveBeenCalledWith(expect.objectContaining({ adminId: null }), A1)
    expect(h.notifyCancel).toHaveBeenCalledWith('link-1', 'Ann Lee')
  })

  it('withdraws a request without touching Zoom', async () => {
    h.rows = [{ id: A1, status: 'waitlisted', attendee_name: 'Ann Lee', share_link_id: null }]
    expect(await cancelMemberRegistration(client(), { eventId: EV, profileId: ME })).toEqual({ success: true })
    expect(h.revokeAdmission).not.toHaveBeenCalled()
    expect(h.updates).toEqual([expect.objectContaining({ status: 'revoked', cancelled_by: null })])
  })

  it('is idempotent once nothing is live', async () => {
    h.rows = [{ id: A1, status: 'revoked', attendee_name: 'Ann Lee', share_link_id: 'link-1' }]
    expect(await cancelMemberRegistration(client(), { eventId: EV, profileId: ME })).toEqual({ success: true })
    expect(h.revokeAdmission).not.toHaveBeenCalled()
    expect(h.notifyCancel).not.toHaveBeenCalled()
  })

  it('reports a failure to cancel', async () => {
    h.rows = [{ id: A1, status: 'active', attendee_name: 'Ann Lee', share_link_id: null }]
    h.revokeAdmission.mockRejectedValue(new Error('zoom down'))
    expect(await cancelMemberRegistration(client(), { eventId: EV, profileId: ME })).toEqual({ success: false, error: 'Could not cancel. Please try again.' })
  })
})
