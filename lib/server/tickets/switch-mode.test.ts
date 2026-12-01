import { beforeEach, describe, expect, it, vi } from 'vitest'

const emailJoinLink = vi.fn()
vi.mock('./link-email', () => ({ emailJoinLink: (...a: unknown[]) => emailJoinLink(...a) }))

import { switchAdmissionMode } from './switch-mode'
import type { TicketAdmission } from './redeem'

type Call = { table: string; op: string; values?: unknown; filters: [string, unknown][] }

/** A Supabase stand-in: rpc answers come from a queue; table calls are recorded. */
function fake(opts: { rpc: { data?: unknown; error?: { code: string } }[]; event?: object; liveCount?: number }) {
  const calls: Call[] = []
  const rpcCalls: Record<string, unknown>[] = []
  const rpc = vi.fn(async (_name: string, args: Record<string, unknown>) => {
    rpcCalls.push(args)
    const next = opts.rpc.shift() ?? {}
    return { data: next.data ?? null, error: next.error ?? null }
  })
  const from = (table: string) => {
    const call: Call = { table, op: 'select', filters: [] }
    calls.push(call)
    const chain: Record<string, unknown> = {}
    for (const m of ['eq', 'in', 'is']) chain[m] = (k: string, v: unknown) => { call.filters.push([k, v]); return chain }
    chain.select = (_c?: string, o?: { head?: boolean }) => { if (o?.head) call.op = 'count'; return chain }
    chain.update = (v: unknown) => { call.op = 'update'; call.values = v; return chain }
    chain.insert = (v: unknown) => { call.op = 'insert'; call.values = v; return Promise.resolve({ error: null }) }
    chain.maybeSingle = async () => ({ data: table === 'calendar_events' ? opts.event ?? null : null, error: null })
    chain.then = (res: (v: unknown) => unknown) => res({ error: null, count: opts.liveCount ?? 0 })
    return chain
  }
  return { supabase: { rpc, from } as never, calls, rpcCalls }
}

const row = (over: Partial<TicketAdmission> = {}) => ({
  id: 'adm-1', event_id: 'ev-1', attendee_name: 'Ann', attendee_email: 'ann@example.com',
  mode: 'online', status: 'active', zoom_ref: 'old-ref', zoom_join_link: 'https://zoom/old',
  device_token_hash: 'h', device_claimed_at: '2026-12-01T10:00:00Z', ...over,
}) as TicketAdmission

const zoomPort = () => ({ register: vi.fn(), cancel: vi.fn() })

beforeEach(() => emailJoinLink.mockReset())

describe('switchAdmissionMode to in person (2612-DEV-958)', () => {
  it('switches, then cancels the old registrant, then emails the ticket', async () => {
    const switched = row({ mode: 'in_person', zoom_join_link: null })
    const { supabase, calls } = fake({ rpc: [{ data: switched }] })
    const zoom = zoomPort()
    const r = await switchAdmissionMode({ supabase, zoom }, row(), 'in_person', null)
    expect(r.ok).toBe(true)
    expect(zoom.cancel).toHaveBeenCalledWith({ eventId: 'ev-1', ref: 'old-ref' })
    expect(calls.find((c) => c.op === 'update')?.values).toEqual({ zoom_ref: null })
    expect(emailJoinLink).toHaveBeenCalledOnce()
  })

  it('goes back to online with the old link when Zoom refuses the cancel', async () => {
    const { supabase, calls } = fake({ rpc: [{ data: row({ mode: 'in_person', zoom_join_link: null }) }] })
    const zoom = zoomPort()
    zoom.cancel.mockRejectedValue(new Error('zoom down'))
    const r = await switchAdmissionMode({ supabase, zoom }, row(), 'in_person', null)
    expect(r).toEqual({ ok: false, code: 'zoom_failed' })
    const undo = calls.find((c) => c.op === 'update')
    expect(undo?.values).toMatchObject({ mode: 'online', zoom_join_link: 'https://zoom/old', device_token_hash: 'h' })
    expect(undo?.filters).toContainEqual(['mode', 'in_person'])
    expect(emailJoinLink).not.toHaveBeenCalled()
  })

  it('passes on a refusal from the database without touching Zoom', async () => {
    const { supabase } = fake({ rpc: [{ error: { code: 'TK008' } }] })
    const zoom = zoomPort()
    expect(await switchAdmissionMode({ supabase, zoom }, row(), 'in_person', null)).toEqual({ ok: false, code: 'full' })
    expect(zoom.cancel).not.toHaveBeenCalled()
  })
})

describe('switchAdmissionMode to online (2612-DEV-958)', () => {
  const inPerson = row({ mode: 'in_person', zoom_ref: null, zoom_join_link: null })
  const zoomEvent = { source: 'portal', zoom_event_ref: 'z-1' }

  it('checks, registers in Zoom, then writes the switch with the new link', async () => {
    const { supabase, rpcCalls } = fake({ rpc: [{}, { data: row({ zoom_ref: 'new' }) }], event: zoomEvent })
    const zoom = zoomPort()
    zoom.register.mockResolvedValue({ ref: 'new', joinLink: 'https://zoom/new' })
    const r = await switchAdmissionMode({ supabase, zoom }, inPerson, 'online', 'Ann@Example.com')
    expect(r.ok).toBe(true)
    expect(rpcCalls[0]).toMatchObject({ p_check_only: true })
    expect(zoom.register).toHaveBeenCalledWith(expect.objectContaining({ email: 'ann@example.com', admissionId: 'adm-1' }))
    expect(rpcCalls[1]).toMatchObject({ p_check_only: false, p_zoom_ref: 'new', p_join_link: 'https://zoom/new' })
    expect(emailJoinLink).toHaveBeenCalledOnce()
  })

  it('changes nothing when Zoom refuses the registration', async () => {
    const { supabase, rpcCalls } = fake({ rpc: [{}], event: zoomEvent })
    const zoom = zoomPort()
    zoom.register.mockRejectedValue(new Error('zoom down'))
    expect(await switchAdmissionMode({ supabase, zoom }, inPerson, 'online', null)).toEqual({ ok: false, code: 'zoom_failed' })
    expect(rpcCalls).toHaveLength(1)
    expect(emailJoinLink).not.toHaveBeenCalled()
  })

  it('cancels the new registrant when the switch is refused after Zoom said yes', async () => {
    const { supabase } = fake({ rpc: [{}, { error: { code: 'TK008' } }], event: zoomEvent, liveCount: 0 })
    const zoom = zoomPort()
    zoom.register.mockResolvedValue({ ref: 'new', joinLink: 'https://zoom/new' })
    expect(await switchAdmissionMode({ supabase, zoom }, inPerson, 'online', null)).toEqual({ ok: false, code: 'full' })
    expect(zoom.cancel).toHaveBeenCalledWith({ eventId: 'ev-1', ref: 'new' })
  })

  it('keeps a registrant that a live place already uses', async () => {
    const { supabase } = fake({ rpc: [{}, { error: { code: 'TK009' } }], event: zoomEvent, liveCount: 1 })
    const zoom = zoomPort()
    zoom.register.mockResolvedValue({ ref: 'shared', joinLink: 'https://zoom/s' })
    expect(await switchAdmissionMode({ supabase, zoom }, inPerson, 'online', null)).toEqual({ ok: false, code: 'duplicate_email' })
    expect(zoom.cancel).not.toHaveBeenCalled()
  })

  it('never calls Zoom when the check refuses', async () => {
    const { supabase } = fake({ rpc: [{ error: { code: 'TK008' } }], event: zoomEvent })
    const zoom = zoomPort()
    expect(await switchAdmissionMode({ supabase, zoom }, inPerson, 'online', null)).toEqual({ ok: false, code: 'full' })
    expect(zoom.register).not.toHaveBeenCalled()
  })

  it('an event with only a meeting URL switches without Zoom', async () => {
    const { supabase, rpcCalls } = fake({ rpc: [{}, { data: row({ zoom_ref: null }) }], event: { source: 'portal', zoom_event_ref: null } })
    const zoom = zoomPort()
    expect((await switchAdmissionMode({ supabase, zoom }, inPerson, 'online', null)).ok).toBe(true)
    expect(zoom.register).not.toHaveBeenCalled()
    expect(rpcCalls[1]).toMatchObject({ p_check_only: false, p_zoom_ref: null })
  })
})
