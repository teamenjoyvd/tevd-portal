import { describe, expect, it } from 'vitest'
import { ServerTiming } from './server-timing'

describe('ServerTiming', () => {
  it('lists segments in order, then the total', async () => {
    const t = new ServerTiming()
    expect(await t.time('auth', () => 'u1')).toBe('u1')
    await t.time('db', async () => new Promise((r) => setTimeout(r, 5)))
    const header = t.header()
    expect(header).toMatch(/^auth;dur=\d+\.\d, db;dur=\d+\.\d, total;dur=\d+\.\d$/)
    const db = Number(/db;dur=([\d.]+)/.exec(header)![1])
    expect(db).toBeGreaterThanOrEqual(4)
  })

  it('records a segment that throws, and rethrows', async () => {
    const t = new ServerTiming()
    await expect(t.time('db', () => Promise.reject(new Error('down')))).rejects.toThrow('down')
    expect(t.header()).toMatch(/^db;dur=/)
  })

  it('sets the header on a response', () => {
    const res = new ServerTiming().apply(Response.json({ ok: true }))
    expect(res.headers.get('Server-Timing')).toMatch(/^total;dur=/)
  })
})
