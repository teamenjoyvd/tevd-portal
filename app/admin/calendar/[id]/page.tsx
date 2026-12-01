import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { auth } from '@clerk/nextjs/server'
import { createServiceClient } from '@/lib/supabase/service'
import { formatDateTime, formatTime } from '@/lib/format'
import { REMINDER_COLUMNS, withRecipient } from '@/lib/reminders'
import { countVisits, type VisitRow } from '@/lib/journey'
import ReminderTable from './components/ReminderTable'
import { EventHub } from './components/EventHub'
import { HubText } from './components/HubText'
import { UnmatchedParticipants } from './components/UnmatchedParticipants'

/**
 * The admin event hub (ADR-022, 2611-DEV-902): who is coming and how far each
 * person got, then the event's reminders. The admin layout already refuses
 * anyone who is not an admin.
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

  const { data: reminders } = await sb
    .from('notification_queue')
    .select(REMINDER_COLUMNS)
    .eq('event_id', id)
    .order('send_at', { ascending: true })

  // Unique visitors over this event's invite links: the funnel's first step (2612-DEV-938).
  const { data: links } = await sb.from('event_share_links').select('id').eq('event_id', id)
  const linkIds = (links ?? []).map((l) => l.id)
  const { data: visits } = linkIds.length > 0
    ? await sb.from('share_link_visits').select('visit_day, visitor_hash, profile_id, opens, visitors').in('link_id', linkIds)
    : { data: [] as VisitRow[] }
  const linkVisitors = linkIds.length > 0 ? countVisits((visits ?? []) as VisitRow[]).visitors : null

  return (
    <div className="space-y-6 p-0 md:p-2">
      <header className="space-y-1">
        <Link href="/admin/calendar" className="text-xs font-semibold" style={{ color: 'var(--link)' }}>
          ← <HubText k="admin.hub.back" />
        </Link>
        <h1 className="text-lg md:text-xl font-semibold leading-tight" style={{ color: 'var(--text-primary)' }}>
          {event.title}
        </h1>
        <p className="text-xs md:text-sm" style={{ color: 'var(--text-secondary)' }}>
          {formatDateTime(event.start_time)}–{formatTime(event.end_time)}
          {event.event_type ? ` · ${event.event_type}` : ''}
          {' · '}
          <HubText k={event.zoom_event_ref ? 'admin.hub.zoomLinked' : 'admin.hub.zoomNone'} />
          {event.cancelled_at ? <> · <HubText k="admin.hub.cancelled" /></> : null}
        </p>
      </header>

      <EventHub eventId={id} onlineCapacity={event.online_capacity} inPersonCapacity={event.in_person_capacity} linkVisitors={linkVisitors} zoomLinked={!!event.zoom_event_ref} />

      {event.zoom_event_ref ? <UnmatchedParticipants eventId={id} /> : null}

      <section className="space-y-3">
        <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
          <HubText k="admin.hub.reminders" />
        </h2>
        <ReminderTable
          reminders={(reminders ?? []).map(withRecipient)}
          eventId={id}
          remindersEnabled={event.reminders_enabled}
        />
      </section>
    </div>
  )
}
