import type { createServiceClient } from '@/lib/supabase/service'
import { listEventAttention } from './event-attention'
import { digestLines } from './attention-digest'
import { listAttention } from './tickets/admin-views'
import { todaysDoorEvents } from './tickets/door'

type ServiceClient = ReturnType<typeof createServiceClient>

/**
 * 2612-DEV-1074: admin Home. One list of everything waiting for an admin,
 * each line linking to the page where it is done, plus the next event.
 * Counts only: the pages themselves stay the source of the detail.
 */
export type TodoKey = 'trips' | 'roles' | 'coOwnership' | 'los' | 'payments' | 'tickets' | 'events'

export type TodoItem = { key: TodoKey; count: number; href: string }

export type Places = { taken: number; capacity: number | null }

export type NextEvent = {
  id: string
  title: string
  start_time: string
  online: Places
  inPerson: Places
  /** The door list has this event today. */
  doorOpen: boolean
}

export type AdminTodo = { items: TodoItem[]; total: number; next: NextEvent | null }

export const TODO_HREF: Record<TodoKey, string> = {
  trips: '/admin/approval-hub?tab=trips',
  roles: '/admin/approval-hub?tab=roles',
  coOwnership: '/admin/approval-hub?tab=spouse',
  los: '/admin/approval-hub?tab=los',
  payments: '/admin/payments',
  tickets: '/admin/tickets?tab=attention',
  events: '/admin/calendar',
}

/** Only lines with something waiting, in the order above. */
export function todoItems(counts: Record<TodoKey, number>): TodoItem[] {
  return (Object.keys(TODO_HREF) as TodoKey[])
    .filter(key => counts[key] > 0)
    .map(key => ({ key, count: counts[key], href: TODO_HREF[key] }))
}

type JourneyLite = { mode: string | null; exit: string | null }

/** Same rule as the event page (EventHub): a cancelled or revoked place is not taken. */
export function countPlaces(rows: JourneyLite[]): { online: number; inPerson: number } {
  const live = rows.filter(r => r.exit !== 'cancelled' && r.exit !== 'revoked')
  return {
    online: live.filter(r => r.mode === 'online').length,
    inPerson: live.filter(r => r.mode === 'in_person').length,
  }
}

async function pending(supabase: ServiceClient, table: 'trip_registrations' | 'event_role_requests' | 'spouse_link_requests' | 'los_submission_requests'): Promise<number> {
  const { count, error } = await supabase.from(table).select('id', { count: 'exact', head: true }).eq('status', 'pending')
  if (error) throw error
  return count ?? 0
}

async function pendingPayments(supabase: ServiceClient): Promise<number> {
  const { count, error } = await supabase.from('payments').select('id', { count: 'exact', head: true }).eq('admin_status', 'pending')
  if (error) throw error
  return count ?? 0
}

async function nextEvent(supabase: ServiceClient, viewerId: string, now: Date): Promise<NextEvent | null> {
  const { data, error } = await supabase
    .from('calendar_events')
    .select('id, title, start_time, online_capacity, in_person_capacity')
    .gt('end_time', now.toISOString())
    .is('cancelled_at', null)
    .order('start_time')
    .limit(1)
  if (error) throw error
  const event = data[0]
  if (!event) return null

  const [journey, door] = await Promise.all([
    supabase.rpc('event_journey', { p_event_id: event.id, p_viewer: viewerId }),
    todaysDoorEvents(supabase),
  ])
  if (journey.error) throw journey.error
  const places = countPlaces((journey.data ?? []) as JourneyLite[])
  return {
    id: event.id,
    title: event.title,
    start_time: event.start_time,
    online: { taken: places.online, capacity: event.online_capacity },
    inPerson: { taken: places.inPerson, capacity: event.in_person_capacity },
    doorOpen: door.some(d => d.id === event.id),
  }
}

export async function getAdminTodo(supabase: ServiceClient, viewerId: string, now = new Date()): Promise<AdminTodo> {
  const [trips, roles, coOwnership, los, payments, tickets, events, next] = await Promise.all([
    pending(supabase, 'trip_registrations'),
    pending(supabase, 'event_role_requests'),
    pending(supabase, 'spouse_link_requests'),
    pending(supabase, 'los_submission_requests'),
    pendingPayments(supabase),
    listAttention(supabase).then(a => a.stuck.length + a.stillInZoom.length + a.failedEmails.length),
    // The same lines as the calendar's Needs attention list and its daily email.
    listEventAttention(supabase, now).then(a => digestLines(a, '').length),
    nextEvent(supabase, viewerId, now),
  ])
  const items = todoItems({ trips, roles, coOwnership, los, payments, tickets, events })
  return { items, total: items.reduce((sum, i) => sum + i.count, 0), next }
}
