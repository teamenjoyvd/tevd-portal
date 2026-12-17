import { describe, expect, it } from 'vitest'
import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { ADMIN_HOME, ADMIN_NAV, ADMIN_SECTIONS, ADMIN_SETTINGS, adminSectionFor, isUnder } from './nav'

/** Top-level admin pages that only redirect elsewhere (app/admin/<name>/page.tsx calls redirect()). */
const REDIRECT_STUBS = new Set(['operations', 'payable-items', 'guides', 'howtos', 'event-reminders', 'notifications'])

describe('admin menu (2612-DEV-1074)', () => {
  it('puts every page in exactly one section', () => {
    const pages = ADMIN_SECTIONS.flatMap(s => s.pages.map(p => p.href))
    expect(new Set(pages).size).toBe(pages.length)
  })

  it('opens each section on its first page', () => {
    for (const s of ADMIN_SECTIONS.filter(s => s.key !== 'home')) expect(s.href).toBe(s.pages[0].href)
  })

  it('reaches every real top-level admin page', () => {
    const dir = join(__dirname, '..', 'app', 'admin')
    const routes = readdirSync(dir)
      .filter(name => statSync(join(dir, name)).isDirectory() && !name.startsWith('(') && name !== 'components' && name !== 'actions')
      .filter(name => !REDIRECT_STUBS.has(name))
      .filter(name => { try { return statSync(join(dir, name, 'page.tsx')).isFile() } catch { return false } })
      .map(name => `/admin/${name}`)
    const reached = new Set(ADMIN_NAV.map(i => i.href))
    expect(routes.filter(r => !reached.has(r))).toEqual([])
  })

  it('lists Home first and Settings last for the 390px sweep', () => {
    expect(ADMIN_NAV[0].href).toBe(ADMIN_HOME)
    expect(ADMIN_NAV.at(-1)).toBe(ADMIN_SETTINGS)
  })

  it.each([
    ['/admin', 'home'],
    ['/admin/calendar', 'events'],
    ['/admin/calendar/0b96a88e', 'events'],
    ['/admin/door', 'events'],
    ['/admin/bp', 'events'],
    ['/admin/trips/new', 'trips'],
    ['/admin/members/abc', 'people'],
    ['/admin/approval-hub', 'people'],
    ['/admin/items/xyz', 'money'],
    ['/admin/content/guides/1/edit', 'website'],
  ])('%s belongs to %s', (path, key) => {
    expect(adminSectionFor(path)?.key).toBe(key)
  })

  it('gives Settings and unknown pages no section', () => {
    expect(adminSectionFor('/admin/settings')).toBeNull()
    expect(adminSectionFor('/admin/nothing')).toBeNull()
  })

  it('does not match a page that only shares a prefix', () => {
    expect(isUnder('/admin/trips-archive', '/admin/trips')).toBe(false)
    expect(isUnder('/admin/trips/1', '/admin/trips')).toBe(true)
  })

  it('has a Bulgarian label for every section and page, none left in English', () => {
    const labels = [...ADMIN_SECTIONS.flatMap(s => [s.labels, ...s.pages.map(p => p.labels)]), ADMIN_SETTINGS.labels]
    for (const l of labels) expect(l.bg).toMatch(/[а-яА-Я]/)
  })
})
