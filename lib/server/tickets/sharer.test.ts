import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ attended: vi.fn(), registered: vi.fn(), rpc: vi.fn(), fail: false, passes: [] as Record<string, unknown>[], orders: [] as Record<string, unknown>[] }))
vi.mock('@/lib/notifications/share-events', () => ({ notifySharerOfAttendance: h.attended, notifySharerOfRegistration: h.registered }))

import { admissionShareLink, creditOrderShare, notifyArrived } from './sharer'

const db = {
  rpc: h.rpc,
  from: (table: string) => {
    let rows = table === 'ticket_passes' ? h.passes : h.orders
    const q = {
      select: () => q,
      eq: (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === v); return q },
      maybeSingle: async () => (h.fail ? { data: null, error: { code: 'XX000' } } : { data: rows[0] ?? null, error: null }),
    }
    return q
  },
} as never

beforeEach(() => {
  h.attended.mockReset(); h.registered.mockReset(); h.fail = false
  h.rpc.mockReset().mockResolvedValue({ error: null })
  h.passes = [{ id: 'pass-paid', ticket_orders: { share_link_id: 'link-order' } }, { id: 'pass-free', ticket_orders: null }]
  h.orders = [{ id: 'o1', share_link_id: 'link-order', buyer_name: 'Bo' }, { id: 'o2', share_link_id: null, buyer_name: 'Cy' }]
})

describe('sharer notices (2611-DEV-893)', () => {
  it("uses the admission's own link, else its order's", async () => {
    expect(await admissionShareLink(db, { share_link_id: 'link-own', pass_id: 'pass-paid' })).toBe('link-own')
    expect(await admissionShareLink(db, { share_link_id: null, pass_id: 'pass-paid' })).toBe('link-order')
    expect(await admissionShareLink(db, { share_link_id: null, pass_id: 'pass-free' })).toBeNull()
  })

  it('tells each credited arrival, and nobody for the rest', async () => {
    await notifyArrived(db, [
      { share_link_id: null, pass_id: 'pass-paid', attendee_name: 'Ann' },
      { share_link_id: null, pass_id: 'pass-free', attendee_name: 'Dee' },
    ], 'door')
    expect(h.attended.mock.calls).toEqual([['link-order', 'Ann', 'door']])
  })

  it('announces a paid registration through a link, without bumping click_count', async () => {
    await creditOrderShare(db, 'o1')
    await creditOrderShare(db, 'o2')
    expect(h.rpc).not.toHaveBeenCalled()
    expect(h.registered.mock.calls).toEqual([['link-order', 'Bo']])
  })

  it('never throws', async () => {
    h.fail = true
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(creditOrderShare(db, 'o1')).resolves.toBeUndefined()
    expect(h.registered).not.toHaveBeenCalled()
  })
})
