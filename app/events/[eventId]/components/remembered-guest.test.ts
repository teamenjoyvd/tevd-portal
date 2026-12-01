import { describe, expect, it } from 'vitest'
import { GUEST_MAX_AGE_MS, parseGuest, serializeGuest } from './remembered-guest'

const NOW = Date.parse('2026-12-01T12:00:00Z')

describe('remembered guest (2612-DEV-980)', () => {
  it('reads back what was stored, trimmed', () => {
    const raw = serializeGuest({ name: '  Ann Lee ', email: ' ann@example.com ' }, NOW)
    expect(parseGuest(raw, NOW + 1000)).toEqual({ name: 'Ann Lee', email: 'ann@example.com' })
  })

  it('forgets a guest after 180 days', () => {
    const raw = serializeGuest({ name: 'Ann Lee', email: 'ann@example.com' }, NOW)
    expect(parseGuest(raw, NOW + GUEST_MAX_AGE_MS)).not.toBeNull()
    expect(parseGuest(raw, NOW + GUEST_MAX_AGE_MS + 1)).toBeNull()
  })

  it('ignores nothing stored, broken JSON and incomplete entries', () => {
    expect(parseGuest(null, NOW)).toBeNull()
    expect(parseGuest('{', NOW)).toBeNull()
    expect(parseGuest('null', NOW)).toBeNull()
    expect(parseGuest(JSON.stringify({ name: 'Ann Lee', email: 'ann@example.com' }), NOW)).toBeNull()
    expect(parseGuest(JSON.stringify({ name: 'A', email: 'ann@example.com', savedAt: NOW }), NOW)).toBeNull()
    expect(parseGuest(JSON.stringify({ name: 'Ann Lee', email: 'not-an-email', savedAt: NOW }), NOW)).toBeNull()
  })
})
