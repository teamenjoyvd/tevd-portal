import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { auth } from '@clerk/nextjs/server'
import { createServiceClient } from '@/lib/supabase/service'
import { formatDateTime, formatTime } from '@/lib/format'
import { REMINDER_COLUMNS, withRecipient } from '@/lib/reminders'
import { countVisits, type VisitRow } from '@/lib/journey'
import { getTicketFlow } from '@/lib/server/tickets/flow'
import { todaysDoorEvents } from '@/lib/server/tickets/door'
import { Door } from '@/app/admin/door/components/ScannerClient'
import { CancelSessionTickets } from '@/app/admin/tickets/components/TicketLists'
import ReminderTable from './components/ReminderTable'
import { EventOverview, EventPeople } from './components/EventHub'
import { EventTabs } from './components/EventTabs'
import { HubText } from './components/HubText'
import { UnmatchedParticipants } from './components/UnmatchedParticipants'

/**
 * The admin event page (ADR-022, ADR-026): one event's work in one place.
 * Overview, People, the Door on the day, and Reminders (2612-DEV-1076). The
 * admin layout already refuses anyone who is not an admin.
 */
export default async function AdminCalendarEventPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { userId } = await auth()
  if (!userId) redirect('/sign-in')

  const { id } = await params
  const sb = createServiceClient()

  const { data: event } = await sb
    .from('calendar_events')
    .select('id, title, start_time, end_time, event_type, zoom_event_ref, online_capacity, in_person_capacity, reminders_enabled, cancelled_at')
    .eq('id', id)
    .single()

  if (!event) notFound()

  const [{ data: reminders }, { data: links }, flow, doorEvents] = await Promise.all([
    sb.from('notification_queue').select(REMINDER_COLUMNS).eq('event_id', id).order('send_at', { ascending: true }),
    sb.from('event_share_links').select('id').eq('event_id', id),
    getTicketFlow(sb, id),
    todaysDoorEvents(sb),
  ])

  // Unique visitors over this event's invite links: the funnel's first step (2612-DEV-938).
  const linkIds = (links ?? []).map((l) => l.id)
  const { data: visits } = linkIds.length > 0
    ? await sb.from('share_link_visits').select('visit_day, visitor_hash, profile_id, opens, visitors').in('link_id', linkIds)
    : { data: [] as VisitRow[] }
  const linkVisitors = linkIds.length > 0 ? countVisits((visits ?? []) as VisitRow[]).visitors : null

  const door = doorEvents.find((d) => d.id === id)
  // Tickets can still be cancelled: a ticketed event whose tickets and event both stand.
  const ticketed = flow !== null && !flow.event.cancelled

  return (
    <div className="space-y-6 p-0 md:p-2">
      <header className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <Link href="/admin/calendar" className="text-xs font-semibold" style={{ color: 'var(--link)' }}>
            ← <HubText k="admin.hub.back" />
          </Link>
          <h1 className="text-lg md:text-xl font-semibold leading-tight break-words" style={{ color: 'var(--text-primary)' }}>
            {event.title}
          </h1>
          <p className="text-xs md:text-sm" style={{ color: 'var(--text-secondary)' }}>
            {formatDateTime(event.start_time)}–{formatTime(event.end_time)}
            {event.event_type ? ` · ${event.event_type}` : ''}
            {' · '}
            <HubText k={event.zoom_event_ref ? 'admin.hub.zoomLinked' : 'admin.hub.zoomNone'} />
            {event.cancelled_at ? <> · <HubText k="admin.hub.cancelled" /></> : null}
          </p>
        </div>
        <Link
          href={`/admin/calendar?edit=${id}`}
          className="inline-flex items-center justify-center rounded-xl px-4 text-sm font-semibold border flex-shrink-0"
          style={{ minHeight: 44, borderColor: 'var(--border-default)', color: 'var(--text-primary)', backgroundColor: 'var(--bg-card)' }}
        >
          <HubText k="admin.event.edit" />
        </Link>
      </header>

      <EventTabs
        panels={{
          overview: (
            <EventOverview
              eventId={id}
              startTime={event.start_time}
              onlineCapacity={event.online_capacity}
              inPersonCapacity={event.in_person_capacity}
              linkVisitors={linkVisitors}
              actions={ticketed ? <CancelSessionTickets eventId={id} invalidate={['event-registrations', id]} /> : undefined}
            />
          ),
          people: (
            <EventPeople eventId={id} zoomLinked={!!event.zoom_event_ref}>
              {event.zoom_event_ref ? <UnmatchedParticipants eventId={id} /> : null}
            </EventPeople>
          ),
          ...(door ? { door: <Door event={door} /> } : {}),
          reminders: (
            <ReminderTable
              reminders={(reminders ?? []).map(withRecipient)}
              eventId={id}
              remindersEnabled={event.reminders_enabled}
            />
          ),
        }}
      />
    </div>
  )
}
