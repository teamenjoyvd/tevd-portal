import { describe, expect, it } from 'vitest'
import { Constants } from '@/types/supabase'
import { CATEGORIES, NOTIFICATION_TYPES, TYPE_LABELS, categoryOf, safeActionUrl } from '@/lib/notifications/registry'
import { translations } from '@/lib/i18n/translations'

describe('notification registry (2611-DEV-881)', () => {
  it('lists exactly the notification_type enum', () => {
    expect([...NOTIFICATION_TYPES].sort()).toEqual([...Constants.public.Enums.notification_type].sort())
  })

  it('puts every type in exactly one category', () => {
    for (const type of NOTIFICATION_TYPES) {
      const owners = CATEGORIES.filter(c => c.types.includes(type))
      expect(owners.map(c => c.id), type).toHaveLength(1)
      expect(categoryOf(type).id).toBe(owners[0].id)
    }
  })

  it('has an en and bg label for every type and category', () => {
    const keys = [
      ...Object.values(TYPE_LABELS),
      ...CATEGORIES.flatMap(c => [c.label, c.hint]),
    ]
    for (const key of keys) {
      expect(translations[key].en, key).toBeTruthy()
      expect(translations[key].bg, key).toBeTruthy()
    }
  })

  it('maps each email template to at most one category', () => {
    const all = CATEGORIES.flatMap(c => c.emailTemplates)
    expect(new Set(all).size).toBe(all.length)
  })
})

describe('safeActionUrl', () => {
  it('keeps internal paths and http(s) URLs', () => {
    expect(safeActionUrl('/trips/1')).toEqual({ href: '/trips/1', internal: true })
    expect(safeActionUrl('https://example.com/x')).toEqual({ href: 'https://example.com/x', internal: false })
  })

  it('drops anything else', () => {
    expect(safeActionUrl(null)).toBeNull()
    expect(safeActionUrl('')).toBeNull()
    expect(safeActionUrl('javascript:alert(1)')).toBeNull()
    expect(safeActionUrl('//evil.example')).toBeNull()
    expect(safeActionUrl('trips')).toBeNull()
  })
})
