import { describe, expect, it } from 'vitest'
import { renderEmailMessage } from './EmailMessageView'
import { documentExpires, roleCancelled } from './membership'
import { emailSampleGroups } from './samples'
import type { EmailMessage, Lang } from './types'

const ctx = { baseUrl: 'https://portal.example', qrSrc: 'cid:ticket-qr' }
const RED = '#a93b3d'
const samples = emailSampleGroups.flatMap((g) => g.samples)
const each = samples.flatMap((s) => (['bg', 'en'] as const).map((lang) => [s.id, lang, s.build(lang, ctx)] as const))
const isBad = (m: EmailMessage) => m.status?.tone === 'bad' || !!m.facts?.some((f) => f.bad) || !!m.items?.some((i) => i.bad)

describe('every email (2612-DEV-1060)', () => {
  it('40 sent today and 7 missing, each listed once', () => {
    expect(emailSampleGroups.map((g) => [g.missing ?? false, g.samples.length])).toEqual([[false, 10], [false, 8], [false, 6], [false, 14], [false, 2], [true, 7]])
    expect(new Set(samples.map((s) => s.id)).size).toBe(47)
  })

  it.each(each)('%s in %s: complete, and red only for bad news', async (_id, lang, m) => {
    const html = await renderEmailMessage(m, lang, ctx.baseUrl)
    expect(html).toContain(`lang="${lang}"`)
    expect(html).not.toMatch(/undefined|null|NaN|Invalid Date|\[object/)
    expect(html).not.toContain('<script')
    for (const text of [m.subject, m.heading, m.footer]) expect(text.trim()).not.toBe('')
    expect(html.includes(RED)).toBe(isBad(m))
    // Every link goes to the portal.
    for (const [, href] of html.matchAll(/<a [^>]*href="([^"]+)"/g)) expect(href.startsWith(ctx.baseUrl)).toBe(true)
  })

  it.each(samples.map((s) => [s.id, s] as const))('%s is written in each language', (_id, s) => {
    const [bg, en] = (['bg', 'en'] as const).map((l) => s.build(l, ctx))
    expect(bg.heading).toMatch(/[а-я]/i)
    // Only names and an admin's words stay as typed, and no heading holds those.
    expect(en.heading + (en.text ?? '') + (en.note ?? '') + (en.button?.label ?? '') + en.footer).not.toMatch(/[а-я]/i)
  })

  it.each(each)('%s in %s: one main action', (_id, _lang, m) => {
    expect(m.button !== undefined && m.link !== undefined).toBe(false)
  })
})

describe('wording that depends on the facts', () => {
  const doc = (lang: Lang, daysLeft: number) => documentExpires(lang, { document: 'id', expires: '2027-01-12T12:00:00Z', daysLeft, url: ctx.baseUrl })

  it('a document turns red at 30 days, and counts one day properly', () => {
    expect(doc('bg', 31).status).toBeUndefined()
    expect(doc('bg', 30).status?.text).toBe('Остават 30 дни')
    expect(doc('bg', 1).status?.text).toBe('Остава 1 ден')
    expect(doc('en', 1).subject).toBe('1 day left: your ID card is expiring')
    expect(doc('en', 0).status?.text).toBe('Last day')
  })

  it('a cancelled role says the place went only when it did', () => {
    const event = { title: 'Meeting', start: '2026-12-22T17:30:00Z' }
    expect(roleCancelled('en', { event, role: 'Host', url: ctx.baseUrl, placeEnded: true }).button?.label).toBe('Register')
    expect(roleCancelled('en', { event, role: 'Host', url: ctx.baseUrl, placeEnded: false }).text).toBeUndefined()
  })
})
