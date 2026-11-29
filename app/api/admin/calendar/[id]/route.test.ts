import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

// 2611-DEV-827 (epic #821): DELETE is the one cancel action. It calls
// cancel_event(id, 'admin'), which deletes an event nobody is attached to and
// cancels any other; the event-cancellations job sends every notice. These
// replace 2608-DEV-764's 409 / deleteRegistrations tests: that two-step is
// gone, and no route deletes registrations any more. What cancel_event decides
// is tested in SQL (supabase/tests/event-cancel.sql).

type Result = { data?: unknown; error: { message: string } | null; count?: number | null }

/** One recorded supabase-js call chain, so a test can assert what was issued. */
type Issued = { table: string; ops: string[] }

const issued: Issued[] = []

/**
 * Chainable stub. `resolve` decides the result from the table and the ops seen,
 * which is what distinguishes the three guest_registrations/calendar_events
 * queries this handler makes from each other.
 */
function chainable(table: string, resolve: (c: Issued) => Result): Record<string, unknown> {
  const call: Issued = { table, ops: [] }
  issued.push(call)
  const obj: Record<string, unknown> = {}
  for (const op of ['select', 'eq', 'is', 'or', 'delete', 'update', 'insert', 'order']) {
    obj[op] = (...args: unknown[]) => {
      // Record the count/head select distinctly — it is the registration probe.
      call.ops.push(op === 'select' && typeof args[1] === 'object' ? 'select:count' : op)
      return obj
    }
  }
  obj.single = () => Promise.resolve(resolve(call))
  obj.maybeSingle = () => Promise.resolve(resolve(call))
  obj.then = (ok: (v: Result) => void, bad: (e: unknown) => void) =>
    Promise.resolve(resolve(call)).then(ok, bad)
  return obj
}

const mockAuth = vi.fn()
const mockCreateServiceClient = vi.fn()
const mockRpc = vi.fn()
const mockNotifyCancellation = vi.fn()

vi.mock('@clerk/nextjs/server', () => ({ auth: () => mockAuth() }))
vi.mock('@/lib/supabase/service', () => ({ createServiceClient: () => mockCreateServiceClient() }))
vi.mock('@/lib/notifications/guest-event-changes', () => ({
  diffEventFields: () => [],
  notifyGuestsOfEventUpdate: vi.fn(),
  notifyGuestsOfEventCancellation: (...args: unknown[]) => mockNotifyCancellation(...args),
}))

beforeEach(() => {
  issued.length = 0
  mockAuth.mockReset()
  mockCreateServiceClient.mockReset()
  mockRpc.mockReset()
  mockNotifyCancellation.mockReset()
})

/** Admin caller; the cancel_event / restore_event RPC answers `outcome`. */
function mockSupabase(outcome: string, error: { message: string } | null = null): SupabaseClient {
  return {
    from: (table: string) => chainable(table, () => ({ data: { id: 'p_admin', role: 'admin' }, error: null })),
    rpc: mockRpc.mockResolvedValue({ data: error ? null : outcome, error }),
  } as unknown as SupabaseClient
}

const params = Promise.resolve({ id: 'ev_1' })
const req = (query = '') =>
  new Request(`http://localhost/api/admin/calendar/ev_1${query}`, { method: 'DELETE' })

/** Did any chain issue a bare table delete? */
const bareDeleteIssued = () => issued.some(c => c.ops.includes('delete'))

describe('DELETE /api/admin/calendar/[id]', () => {
  it('returns 401 when unauthenticated and touches nothing', async () => {
    mockAuth.mockResolvedValue({ userId: null })
    const { DELETE } = await import('@/app/api/admin/calendar/[id]/route')

    const res = await DELETE(req(), { params })
    expect(res.status).toBe(401)
    expect(bareDeleteIssued()).toBe(false)
    expect(mockRpc).not.toHaveBeenCalled()
  })

  it('returns 403 for a non-admin caller and touches nothing', async () => {
    mockAuth.mockResolvedValue({ userId: 'clerk_member' })
    mockCreateServiceClient.mockReturnValue({
      from: () => chainable('profiles', () => ({ data: { id: 'p_m', role: 'member' }, error: null })),
      rpc: mockRpc,
    } as unknown as SupabaseClient)
    const { DELETE } = await import('@/app/api/admin/calendar/[id]/route')

    const res = await DELETE(req(), { params })
    expect(res.status).toBe(403)
    expect(bareDeleteIssued()).toBe(false)
    expect(mockRpc).not.toHaveBeenCalled()
  })

  it('asks cancel_event and reports a deletion', async () => {
    mockAuth.mockResolvedValue({ userId: 'clerk_admin' })
    mockCreateServiceClient.mockReturnValue(mockSupabase('deleted'))
    const { DELETE } = await import('@/app/api/admin/calendar/[id]/route')

    const res = await DELETE(req(), { params })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ outcome: 'deleted', deleted: true })
    expect(mockRpc).toHaveBeenCalledWith('cancel_event', { p_event_id: 'ev_1', p_source: 'admin' })
    expect(bareDeleteIssued()).toBe(false)
  })

  it('reports a cancellation and sends nothing itself', async () => {
    mockAuth.mockResolvedValue({ userId: 'clerk_admin' })
    mockCreateServiceClient.mockReturnValue(mockSupabase('cancelled'))
    const { DELETE } = await import('@/app/api/admin/calendar/[id]/route')

    const res = await DELETE(req(), { params })
    expect(await res.json()).toEqual({ outcome: 'cancelled', deleted: false })
    expect(mockNotifyCancellation).not.toHaveBeenCalled()
    expect(bareDeleteIssued()).toBe(false)
  })

  it('ignores the old deleteRegistrations confirmation', async () => {
    mockAuth.mockResolvedValue({ userId: 'clerk_admin' })
    mockCreateServiceClient.mockReturnValue(mockSupabase('cancelled'))
    const { DELETE } = await import('@/app/api/admin/calendar/[id]/route')

    const res = await DELETE(req('?deleteRegistrations=true'), { params })
    expect(await res.json()).toEqual({ outcome: 'cancelled', deleted: false })
    expect(mockRpc).toHaveBeenCalledTimes(1)
    expect(mockRpc).not.toHaveBeenCalledWith('admin_delete_event_with_registrations', expect.anything())
  })

  it('answers 404 for an unknown event', async () => {
    mockAuth.mockResolvedValue({ userId: 'clerk_admin' })
    mockCreateServiceClient.mockReturnValue(mockSupabase('not_found'))
    const { DELETE } = await import('@/app/api/admin/calendar/[id]/route')
    expect((await DELETE(req(), { params })).status).toBe(404)
  })

  it('surfaces an RPC failure as 500', async () => {
    mockAuth.mockResolvedValue({ userId: 'clerk_admin' })
    mockCreateServiceClient.mockReturnValue(mockSupabase('', { message: 'boom' }))
    const { DELETE } = await import('@/app/api/admin/calendar/[id]/route')
    expect((await DELETE(req(), { params })).status).toBe(500)
  })
})

describe('POST /api/admin/calendar/[id]/restore', () => {
  const post = () => new Request('http://localhost/api/admin/calendar/ev_1/restore', { method: 'POST' })

  it('restores through restore_event', async () => {
    mockAuth.mockResolvedValue({ userId: 'clerk_admin' })
    mockCreateServiceClient.mockReturnValue(mockSupabase('restored'))
    const { POST } = await import('@/app/api/admin/calendar/[id]/restore/route')

    const res = await POST(post(), { params })
    expect(res.status).toBe(200)
    expect(mockRpc).toHaveBeenCalledWith('restore_event', { p_event_id: 'ev_1' })
  })

  it('answers 409 for an event that is not cancelled, 404 for none', async () => {
    mockAuth.mockResolvedValue({ userId: 'clerk_admin' })
    const { POST } = await import('@/app/api/admin/calendar/[id]/restore/route')
    mockCreateServiceClient.mockReturnValue(mockSupabase('not_cancelled'))
    expect((await POST(post(), { params })).status).toBe(409)
    mockCreateServiceClient.mockReturnValue(mockSupabase('not_found'))
    expect((await POST(post(), { params })).status).toBe(404)
  })

  it('refuses a non-admin and touches nothing', async () => {
    mockAuth.mockResolvedValue({ userId: 'clerk_member' })
    mockCreateServiceClient.mockReturnValue({
      from: () => chainable('profiles', () => ({ data: { id: 'p_m', role: 'member' }, error: null })),
      rpc: mockRpc,
    } as unknown as SupabaseClient)
    const { POST } = await import('@/app/api/admin/calendar/[id]/restore/route')
    expect((await POST(post(), { params })).status).toBe(403)
    expect(mockRpc).not.toHaveBeenCalled()
  })
})
