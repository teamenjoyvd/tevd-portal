// lib/notifications/feed-query.ts — the query string of GET /api/notifications
// (2611-DEV-881). Pure, so the client builds and the server parses the same shape.

import { categoryById, type NotificationType } from '@/lib/notifications/registry'

/** Rows per page. Old clients send no `limit` and get DEFAULT_LIMIT. */
export const PAGE_SIZE = 30
export const DEFAULT_LIMIT = 100
export const MAX_LIMIT = 100

export type ReadStatus = 'all' | 'unread' | 'read'

export type FeedFilters = {
  category: string | null
  status: ReadStatus
  q: string
}

export type FeedQuery = {
  limit: number
  /** created_at of the last row already shown; the next page starts there (inclusive). */
  before: string | null
  types: NotificationType[] | null
  status: ReadStatus
  q: string
}

/**
 * Search text safe to place inside a PostgREST `or=(…ilike…)` filter. Commas,
 * parentheses, quotes and backslashes are filter syntax there, and `*` / `%` /
 * `_` are wildcards, so they are dropped rather than escaped.
 */
export function sanitizeSearch(raw: string): string {
  return raw.replace(/[,()"'\\*%_:]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)
}

export function parseFeedQuery(params: URLSearchParams): FeedQuery {
  const rawLimit = Number.parseInt(params.get('limit') ?? '', 10)
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, MAX_LIMIT) : DEFAULT_LIMIT

  const rawBefore = params.get('before')
  const before = rawBefore && !Number.isNaN(Date.parse(rawBefore)) ? new Date(rawBefore).toISOString() : null

  const category = params.get('category')
  const cat = category ? categoryById(category) : undefined
  const types = cat && cat.types.length > 0 ? [...cat.types] : null

  const rawStatus = params.get('status')
  const status: ReadStatus = rawStatus === 'unread' || rawStatus === 'read' ? rawStatus : 'all'

  return { limit, before, types, status, q: sanitizeSearch(params.get('q') ?? '') }
}

export function buildFeedSearch(filters: FeedFilters, limit: number, before?: string | null): string {
  const p = new URLSearchParams({ limit: String(limit) })
  if (before) p.set('before', before)
  if (filters.category) p.set('category', filters.category)
  if (filters.status !== 'all') p.set('status', filters.status)
  const q = filters.q.trim()
  if (q) p.set('q', q)
  return p.toString()
}

export type NotificationUpdate = { is_read?: boolean; deleted_at?: string }

/**
 * The only changes a member may make to one of their notifications, as
 * PATCH /api/notifications/[id] accepts them (2611-DEV-881). The route used
 * to copy `is_read` and `deleted_at` straight from the body, so
 * `deleted_at: null` restored a deleted row and any string was written as the
 * timestamp.
 *
 *   { is_read: true | false }   mark read / unread
 *   { deleted: true }           soft-delete, stamped with the server's clock
 *   { deleted_at: <non-null> }  same as deleted: true (the previous client's shape)
 */
export function parseNotificationUpdate(body: unknown): NotificationUpdate | null {
  if (!body || typeof body !== 'object') return null
  const b = body as Record<string, unknown>
  const update: NotificationUpdate = {}
  if ('is_read' in b) {
    if (typeof b.is_read !== 'boolean') return null
    update.is_read = b.is_read
  }
  const wantsDelete = b.deleted === true || (typeof b.deleted_at === 'string' && b.deleted_at !== '')
  if (wantsDelete) update.deleted_at = new Date().toISOString()
  return Object.keys(update).length > 0 ? update : null
}
