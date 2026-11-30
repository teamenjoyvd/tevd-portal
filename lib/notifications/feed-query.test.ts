import { describe, expect, it } from 'vitest'
import {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  buildFeedSearch,
  parseFeedQuery,
  parseNotificationUpdate,
  sanitizeSearch,
} from '@/lib/notifications/feed-query'

const parse = (qs: string) => parseFeedQuery(new URLSearchParams(qs))

describe('parseFeedQuery (2611-DEV-881)', () => {
  it('defaults so the previous client still gets a bounded array', () => {
    expect(parse('')).toEqual({ limit: DEFAULT_LIMIT, before: null, types: null, status: 'all', q: '' })
  })

  it('caps the limit and ignores junk', () => {
    expect(parse('limit=5000').limit).toBe(MAX_LIMIT)
    expect(parse('limit=-1').limit).toBe(DEFAULT_LIMIT)
    expect(parse('limit=abc').limit).toBe(DEFAULT_LIMIT)
  })

  it('normalises the cursor and drops an invalid one', () => {
    expect(parse('before=2026-11-30T10:00:00Z').before).toBe('2026-11-30T10:00:00.000Z')
    expect(parse('before=yesterday').before).toBeNull()
  })

  it('turns a category into its types and ignores unknown or email-only ones', () => {
    expect(parse('category=events').types).toEqual(['event_fetched', 'event_cancelled'])
    expect(parse('category=payments').types).toBeNull()
    expect(parse('category=nope').types).toBeNull()
  })

  it('accepts only known statuses', () => {
    expect(parse('status=unread').status).toBe('unread')
    expect(parse('status=read').status).toBe('read')
    expect(parse('status=deleted').status).toBe('all')
  })

  it('round-trips with buildFeedSearch', () => {
    const qs = buildFeedSearch({ category: 'trips', status: 'unread', q: ' Sofia ' }, 30, '2026-11-30T10:00:00.000Z')
    expect(parse(qs)).toEqual({
      limit: 30,
      before: '2026-11-30T10:00:00.000Z',
      types: ['trip_request', 'trip_created', 'trip_message', 'trip_attachment'],
      status: 'unread',
      q: 'Sofia',
    })
  })
})

describe('sanitizeSearch', () => {
  it('removes PostgREST filter syntax and wildcards', () => {
    expect(sanitizeSearch('a,b)or(id.eq.1')).toBe('a b or id.eq.1')
    expect(sanitizeSearch('100%_*"\\\'')).toBe('100')
    expect(sanitizeSearch('x'.repeat(200))).toHaveLength(80)
  })
})

describe('parseNotificationUpdate', () => {
  it('accepts read and unread', () => {
    expect(parseNotificationUpdate({ is_read: true })).toEqual({ is_read: true })
    expect(parseNotificationUpdate({ is_read: false })).toEqual({ is_read: false })
  })

  it('stamps a delete with the server clock, whatever the client sent', () => {
    const before = Date.now()
    const u = parseNotificationUpdate({ deleted_at: '1999-01-01T00:00:00Z' })
    expect(Date.parse(u!.deleted_at!)).toBeGreaterThanOrEqual(before)
    expect(parseNotificationUpdate({ deleted: true })?.deleted_at).toBeTruthy()
  })

  it('refuses an undelete and anything else', () => {
    expect(parseNotificationUpdate({ deleted_at: null })).toBeNull()
    expect(parseNotificationUpdate({ is_read: 'yes' })).toBeNull()
    expect(parseNotificationUpdate({ title: 'x' })).toBeNull()
    expect(parseNotificationUpdate(null)).toBeNull()
  })
})
