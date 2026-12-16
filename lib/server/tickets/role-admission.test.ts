import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { createServiceClient } from '@/lib/supabase/service'
import { revokeRoleAdmission } from './role-admission'

const h = vi.hoisted(() => ({ revoke: vi.fn(), rows: [] as { id: string }[], filters: [] as unknown[][], error: null as unknown }))
vi.mock('./admin', () => ({ revokeAdmission: h.revoke }))
vi.mock('@/lib/server/zoom/port', () => ({ createZoomPort: () => ({}) }))

function client() {
  const chain = {
    select: () => chain,
    eq: (...args: unknown[]) => { h.filters.push(['eq', ...args]); return chain },
    in: (...args: unknown[]) => { h.filters.push(['in', ...args]); return chain },
    then: (resolve: (v: unknown) => void) => resolve({ data: h.rows, error: h.error }),
  }
  return { from: () => chain } as unknown as ReturnType<typeof createServiceClient>
}

beforeEach(() => {
  vi.clearAllMocks()
  h.rows = []
  h.filters = []
  h.error = null
})

describe('revokeRoleAdmission (2612-DEV-926)', () => {
  it('revokes only the live places the role gave, as the actor', async () => {
    h.rows = [{ id: 'a1' }]
    expect(await revokeRoleAdmission(client(), { eventId: 'e1', profileId: 'p1', actorId: 'admin-1' })).toBe(true)
    expect(h.filters).toContainEqual(['eq', 'admitted_via', 'role'])
    expect(h.filters).toContainEqual(['eq', 'ticket_passes.holder_profile_id', 'p1'])
    expect(h.filters).toContainEqual(['in', 'status', ['pending_zoom', 'active']])
    expect(h.revoke).toHaveBeenCalledWith(expect.objectContaining({ adminId: 'admin-1' }), 'a1')
  })

  it('says no place ended when the role gave none', async () => {
    expect(await revokeRoleAdmission(client(), { eventId: 'e1', profileId: 'p1', actorId: null })).toBe(false)
    expect(h.revoke).not.toHaveBeenCalled()
  })

  it('never throws: the role change already happened', async () => {
    h.rows = [{ id: 'a1' }]
    h.revoke.mockRejectedValue(new Error('zoom down'))
    await expect(revokeRoleAdmission(client(), { eventId: 'e1', profileId: 'p1', actorId: null })).resolves.toBe(false)
    h.error = { code: 'XX000' }
    await expect(revokeRoleAdmission(client(), { eventId: 'e1', profileId: 'p1', actorId: null })).resolves.toBe(false)
  })
})
