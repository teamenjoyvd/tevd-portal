// lib/notifications/registry.ts — the one map of what a member notification is
// (2611-DEV-881). Shared by the page, the bell popup, the preferences API and
// the email gate, so a new notification_type is added in ONE place: here.
//
// Safe for client and server: no server imports.

import type { Database } from '@/types/supabase'
import type { TranslationKey } from '@/lib/i18n/translations'

export type NotificationType = Database['public']['Enums']['notification_type']

/**
 * Every notification_type value. `satisfies` plus the length check in
 * registry.test.ts keeps this in step with the generated enum: a value added by
 * a migration fails the type check here until it is given a category.
 */
export const NOTIFICATION_TYPES = [
  'role_request',
  'trip_request',
  'trip_created',
  'event_fetched',
  'doc_expiry',
  'los_digest',
  'trip_message',
  'trip_attachment',
  'spouse_link_request',
  'ticket_alert',
  'event_cancelled',
] as const satisfies readonly NotificationType[]

export type CategoryId = 'trips' | 'events' | 'requests' | 'tickets' | 'account' | 'network' | 'payments'

export type Tone = 'info' | 'alert' | 'success' | 'neutral' | 'pending'

export type Category = {
  id: CategoryId
  label: TranslationKey
  /** Shown under the label in the preferences sheet. */
  hint: TranslationKey
  /** In-app notification types this category covers. Empty: email only. */
  types: readonly NotificationType[]
  /**
   * `sendNotificationEmail` template keys this category covers. Empty: in-app
   * only. Transactional mail (ticket links, sign-in links, ABO verification)
   * is never listed: there the email IS the feature.
   */
  emailTemplates: readonly string[]
  tone: Tone
}

export const CATEGORIES: readonly Category[] = [
  {
    id: 'trips',
    label: 'notif.cat.trips', hint: 'notif.cat.trips.hint',
    types: ['trip_request', 'trip_created', 'trip_message', 'trip_attachment'],
    emailTemplates: ['trip_registration_status'],
    tone: 'success',
  },
  {
    id: 'events',
    label: 'notif.cat.events', hint: 'notif.cat.events.hint',
    types: ['event_fetched', 'event_cancelled'],
    emailTemplates: [],
    tone: 'neutral',
  },
  {
    id: 'requests',
    label: 'notif.cat.requests', hint: 'notif.cat.requests.hint',
    types: ['role_request'],
    emailTemplates: ['event_role_request_result'],
    tone: 'info',
  },
  {
    id: 'tickets',
    label: 'notif.cat.tickets', hint: 'notif.cat.tickets.hint',
    types: ['ticket_alert'],
    emailTemplates: [],
    tone: 'alert',
  },
  {
    id: 'account',
    label: 'notif.cat.account', hint: 'notif.cat.account.hint',
    types: ['spouse_link_request', 'doc_expiry'],
    emailTemplates: ['spouse_link_request', 'doc_expiry'],
    tone: 'pending',
  },
  {
    id: 'network',
    label: 'notif.cat.network', hint: 'notif.cat.network.hint',
    types: ['los_digest'],
    emailTemplates: ['share_guest_registered', 'share_guest_attended', 'share_guest_cancelled', 'share_guest_interested'],
    tone: 'info',
  },
  {
    id: 'payments',
    label: 'notif.cat.payments', hint: 'notif.cat.payments.hint',
    types: [],
    emailTemplates: ['payment_status'],
    tone: 'success',
  },
]

/** Categories that can appear in the feed (they have at least one in-app type). */
export const FEED_CATEGORIES = CATEGORIES.filter(c => c.types.length > 0)

/** Per-type label, shown on each row. */
export const TYPE_LABELS: Record<NotificationType, TranslationKey> = {
  role_request:        'notif.type.roleRequest',
  trip_request:        'notif.type.tripRequest',
  trip_created:        'notif.type.tripCreated',
  event_fetched:       'notif.type.eventFetched',
  doc_expiry:          'notif.type.docExpiry',
  los_digest:          'notif.type.losDigest',
  trip_message:        'notif.type.tripMessage',
  trip_attachment:     'notif.type.tripAttachment',
  spouse_link_request: 'notif.type.spouseLink',
  ticket_alert:        'notif.type.ticketAlert',
  event_cancelled:     'notif.type.eventCancelled',
}

const CATEGORY_BY_TYPE = new Map<NotificationType, Category>(
  CATEGORIES.flatMap(c => c.types.map(t => [t, c] as const)),
)

export function isNotificationType(value: unknown): value is NotificationType {
  return typeof value === 'string' && (NOTIFICATION_TYPES as readonly string[]).includes(value)
}

export function categoryOf(type: NotificationType): Category {
  // Every type is in exactly one category (registry.test.ts), so this is total.
  return CATEGORY_BY_TYPE.get(type)!
}

export function categoryById(id: string): Category | undefined {
  return CATEGORIES.find(c => c.id === id)
}

/** The theme-aware status token pair for a tone (docs/design/DESIGN-SYSTEM.md). */
export function toneStyle(tone: Tone): { bg: string; color: string } {
  return { bg: `var(--status-${tone}-bg)`, color: `var(--status-${tone}-fg)` }
}

/**
 * Where a row may send the member. Producers write internal paths ('/trips/…');
 * anything that is not one, or an http(s) URL, is dropped rather than rendered
 * as a link (a `javascript:` value must never reach an href).
 */
export function safeActionUrl(url: string | null): { href: string; internal: boolean } | null {
  if (!url) return null
  if (url.startsWith('/') && !url.startsWith('//')) return { href: url, internal: true }
  if (/^https?:\/\//i.test(url)) return { href: url, internal: false }
  return null
}
