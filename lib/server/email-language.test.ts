import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ cookie: undefined as string | undefined, rows: new Map<string, string>(), writes: 0, fail: false }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => (h.cookie === undefined ? undefined : { value: h.cookie }) }) }))

import { copyEmailLanguage, emailLanguage, emailLanguages, rememberEmailLanguage, siteLanguage } from './email-language'

const error = () => (h.fail ? { code: '57014' } : null)
const db = {
  from: () => ({
    select: () => ({
      eq: (_: string, email: string) => ({
        maybeSingle: async () => ({ data: h.rows.has(email) ? { lang: h.rows.get(email) } : null, error: error() }),
      }),
      in: async (_: string, emails: string[]) => ({
        data: emails.filter((e) => h.rows.has(e)).map((email) => ({ email, lang: h.rows.get(email) })),
        error: error(),
      }),
    }),
    upsert: async (row: { email: string; lang: string }, options: { ignoreDuplicates: boolean }) => {
      h.writes++
      if (!options.ignoreDuplicates || !h.rows.has(row.email)) h.rows.set(row.email, row.lang)
      return { error: error() }
    },
  }),
} as unknown as Parameters<typeof emailLanguage>[0]

beforeEach(() => {
  h.cookie = undefined
  h.rows.clear()
  h.writes = 0
  h.fail = false
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('siteLanguage', () => {
  it('is English but not chosen without a cookie', async () => {
    expect(await siteLanguage()).toEqual({ lang: 'en', chosen: false })
    h.cookie = 'bg'
    expect(await siteLanguage()).toEqual({ lang: 'bg', chosen: true })
    h.cookie = 'en'
    expect(await siteLanguage()).toEqual({ lang: 'en', chosen: true })
  })
})

describe('rememberEmailLanguage', () => {
  it('stores one row per address, whatever its case', async () => {
    await rememberEmailLanguage(db, ' Ann@Example.com ', { lang: 'en', chosen: true })
    expect([...h.rows]).toEqual([['ann@example.com', 'en']])
  })
  it('writes nothing when nothing changed', async () => {
    h.rows.set('ann@example.com', 'bg')
    await rememberEmailLanguage(db, 'ann@example.com', { lang: 'bg', chosen: true })
    expect(h.writes).toBe(0)
  })
  it('a language nobody chose fills a gap but never replaces one', async () => {
    h.rows.set('ann@example.com', 'bg')
    await rememberEmailLanguage(db, 'ann@example.com', { lang: 'en', chosen: false })
    expect(h.rows.get('ann@example.com')).toBe('bg')
    await rememberEmailLanguage(db, 'bo@example.com', { lang: 'en', chosen: false })
    expect(h.rows.get('bo@example.com')).toBe('en')
  })
  it('a chosen language replaces the old one', async () => {
    h.rows.set('ann@example.com', 'bg')
    await rememberEmailLanguage(db, 'ann@example.com', { lang: 'en', chosen: true })
    expect(h.rows.get('ann@example.com')).toBe('en')
  })
  it('ignores a missing address and never throws', async () => {
    await rememberEmailLanguage(db, null, { lang: 'en', chosen: true })
    await rememberEmailLanguage(db, '  ', { lang: 'en', chosen: true })
    expect(h.writes).toBe(0)
    h.fail = true
    await expect(rememberEmailLanguage(db, 'ann@example.com', { lang: 'en', chosen: true })).resolves.toBeUndefined()
  })
})

describe('reading', () => {
  it('is Bulgarian when unknown or unreadable', async () => {
    h.rows.set('ann@example.com', 'en')
    expect(await emailLanguage(db, 'ANN@example.com')).toBe('en')
    expect(await emailLanguage(db, 'bo@example.com')).toBe('bg')
    h.fail = true
    expect(await emailLanguage(db, 'ann@example.com')).toBe('bg')
  })
  it('reads many at once, leaving unknown ones out', async () => {
    h.rows.set('ann@example.com', 'en')
    expect([...(await emailLanguages(db, ['Ann@example.com', 'bo@example.com', '']))]).toEqual([['ann@example.com', 'en']])
  })
  it('follows a corrected address', async () => {
    h.rows.set('an@example.com', 'en')
    await copyEmailLanguage(db, 'an@example.com', 'ann@example.com')
    expect(h.rows.get('ann@example.com')).toBe('en')
  })
})
