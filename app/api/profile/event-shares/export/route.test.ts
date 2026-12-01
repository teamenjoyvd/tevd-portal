import { describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// 2612-DEV-931: the invites export goes through lib/csv.ts.
vi.mock('@/lib/supabase/with-profile', () => ({
  withProfile: async () => ({ supabase: {}, profile: { id: 'p1', first_name: 'A', last_name: 'B' } }),
}))
vi.mock('@/lib/server/event-shares', () => ({
  fetchEventShares: async () => ({
    error: null,
    data: [
      {
        event: { title: 'Вечер', start_time: '2026-12-03T17:00:00Z' },
        share_method: 'link', created_at: '2026-12-01T08:30:00Z', opens: 4, visitors: 3,
        guests: [{ name: '=cmd()', email: 'x@example.com', stage: 'registered', exit: null, attended_at: null }],
      },
      { event: { title: 'Empty', start_time: '2026-12-04T17:00:00Z' }, share_method: 'qr', created_at: '2026-12-01T09:00:00Z', opens: 0, visitors: 0, guests: [] },
    ],
  }),
}))

const { GET } = await import('./route')

describe('GET /api/profile/event-shares/export', () => {
  it('a BOM, ; columns, Sofia dates, and a guest-typed formula kept as text', async () => {
    const res = await GET(new NextRequest('http://localhost/api/profile/event-shares/export?format=csv'))
    expect(res.headers.get('Content-Type')).toBe('text/csv; charset=utf-8')
    // Response.text() drops a BOM while decoding, so read the bytes.
    const bytes = new Uint8Array(await res.arrayBuffer())
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    const [header, first, second] = new TextDecoder().decode(bytes).split('\r\n')
    expect(header.split(';')).toHaveLength(10)
    expect(first).toBe(`"Вечер";"03.12.2026";"link";"01.12.2026, 10:30";4;3;"'=cmd()";"x@example.com";"registered";""`)
    expect(second).toBe(`"Empty";"04.12.2026";"qr";"01.12.2026, 11:00";0;0;"";"";"";""`)
  })
})
