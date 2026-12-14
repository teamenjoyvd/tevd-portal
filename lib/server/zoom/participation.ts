import type { createServiceClient } from '@/lib/supabase/service'
import { listParticipantReport, listPastInstances, ZoomError, type ZoomPastInstance, type ZoomReportRow } from './client'

// ADR-022 step 1b: after a Zoom session, settle each admission's minutes from
// Zoom's participants report. The live webhook only keeps the first join and
// the last leave, and a webhook can be missed; the report is Zoom's own record.

type Supabase = ReturnType<typeof createServiceClient>

export type ParticipationZoom = {
  instances(eventRef: string): Promise<ZoomPastInstance[]>
  report(eventRef: string, instanceUuid: string): Promise<ZoomReportRow[]>
}

export const zoomParticipation: ParticipationZoom = { instances: listPastInstances, report: listParticipantReport }

/** Sessions that ended this long ago are settled; matches the cron gate in 20261130000400. */
export const SETTLE_AFTER_MS = 30 * 60 * 1000
export const SETTLE_WITHIN_MS = 7 * 24 * 60 * 60 * 1000
/** Zoom can take a while to list a past session; until then, wait rather than fall back. */
const REPORT_GRACE_MS = 2 * 60 * 60 * 1000
/** A past session farther than this from the event's start is another occurrence. */
export const SAME_SESSION_MS = 4 * 60 * 60 * 1000
const EVENTS_PER_RUN = 20

type Event = { id: string; zoom_event_ref: string; start_time: string; end_time: string }
type Admission = { id: string; zoom_ref: string | null; attendee_email: string | null; attended_online_at: string | null; zoom_left_at: string | null }

/** The past session closest to the event's start, if one is close enough. */
export function pickInstance(instances: ZoomPastInstance[], startTime: string): ZoomPastInstance | null {
  const start = Date.parse(startTime)
  let best: ZoomPastInstance | null = null
  let gap = Infinity
  for (const i of instances) {
    const d = Math.abs(Date.parse(i.start_time) - start)
    if (d < gap) { best = i; gap = d }
  }
  return gap <= SAME_SESSION_MS ? best : null
}

/** Whole minutes per admission from report rows: by registrant, else by email. */
export function minutesFromReport(rows: ZoomReportRow[], admissions: Admission[]): Map<string, number> {
  const byRef = new Map<string, number>()
  const byEmail = new Map<string, number>()
  for (const r of rows) {
    if (r.registrant_id) byRef.set(r.registrant_id, (byRef.get(r.registrant_id) ?? 0) + r.duration)
    const email = r.user_email?.trim().toLowerCase()
    if (email) byEmail.set(email, (byEmail.get(email) ?? 0) + r.duration)
  }
  const out = new Map<string, number>()
  for (const a of admissions) {
    const seconds = (a.zoom_ref !== null ? byRef.get(a.zoom_ref) : undefined)
      ?? (a.attendee_email !== null ? byEmail.get(a.attendee_email.trim().toLowerCase()) : undefined)
      ?? 0
    out.set(a.id, Math.floor(seconds / 60))
  }
  return out
}

export type UnmatchedParticipant = { key: string; name: string; email: string | null; minutes: number }

/**
 * 2612-DEV-936: report rows no admission claims, by registrant or email: a
 * person who joined under another address, a forwarded link, a host. One row
 * per person (email, else display name), minutes summed over rejoins. Less
 * than a minute in total is noise and is left out.
 */
export function unmatchedFromReport(rows: ZoomReportRow[], admissions: Admission[]): UnmatchedParticipant[] {
  const refs = new Set(admissions.flatMap((a) => (a.zoom_ref !== null ? [a.zoom_ref] : [])))
  const emails = new Set(admissions.flatMap((a) => (a.attendee_email !== null ? [a.attendee_email.trim().toLowerCase()] : [])))
  const people = new Map<string, { name: string; email: string | null; seconds: number }>()
  for (const r of rows) {
    if (r.registrant_id && refs.has(r.registrant_id)) continue
    const email = r.user_email?.trim().toLowerCase() || null
    if (email !== null && emails.has(email)) continue
    const name = r.name?.trim() ?? ''
    if (email === null && name === '') continue
    const key = email !== null ? `email:${email}` : `name:${name.toLowerCase()}`
    const p = people.get(key) ?? { name, email, seconds: 0 }
    if (p.name === '' && name !== '') p.name = name
    p.seconds += r.duration
    people.set(key, p)
  }
  return [...people.entries()]
    .map(([key, p]) => ({ key, name: p.name || (p.email ?? ''), email: p.email, minutes: Math.floor(p.seconds / 60) }))
    .filter((p) => p.minutes > 0)
}

/** Without the report: first join to last leave, or to the event's end if no leave arrived. */
export function minutesFromWebhook(a: Admission, endTime: string): number {
  if (a.attended_online_at === null) return 0
  const from = Date.parse(a.attended_online_at)
  const to = Math.min(Date.parse(a.zoom_left_at ?? endTime), Date.parse(endTime))
  return Math.max(0, Math.floor((to - from) / 60000))
}

/** Zoom refused for good (no scope, no plan, not allow-listed, gone): use the webhook. */
const noReport = (err: unknown) => err instanceof ZoomError && err.kind === 'permanent'

export async function journeyFinalize({ supabase, zoom = zoomParticipation, now = Date.now() }: { supabase: Supabase; zoom?: ParticipationZoom; now?: number }) {
  const { data: events, error } = await supabase
    .from('calendar_events')
    .select('id, zoom_event_ref, start_time, end_time')
    .not('zoom_event_ref', 'is', null)
    .is('participation_settled_at', null)
    .lt('end_time', new Date(now - SETTLE_AFTER_MS).toISOString())
    .gt('end_time', new Date(now - SETTLE_WITHIN_MS).toISOString())
    .order('end_time', { ascending: true })
    .limit(EVENTS_PER_RUN)
  if (error) throw error

  const result = { settled: 0, fromReport: 0, fromWebhook: 0, waiting: 0, failed: 0 }
  for (const event of (events ?? []) as Event[]) {
    try {
      const outcome = await settle(supabase, zoom, event, now)
      if (outcome === 'waiting') { result.waiting++; continue }
      result.settled++
      if (outcome === 'report') result.fromReport++
      else result.fromWebhook++
    } catch (err) {
      result.failed++
      console.error('[journey-finalize]', event.id, err instanceof Error ? err.name : 'error')
    }
  }
  return result
}

async function settle(supabase: Supabase, zoom: ParticipationZoom, event: Event, now: number): Promise<'report' | 'webhook' | 'waiting'> {
  const { data, error } = await supabase
    .from('ticket_admissions')
    .select('id, zoom_ref, attendee_email, attended_online_at, zoom_left_at')
    .eq('event_id', event.id)
    .eq('mode', 'online')
  if (error) throw error
  const admissions = (data ?? []) as Admission[]

  let minutes: Map<string, number> | null = null
  let unmatched: UnmatchedParticipant[] = []
  if (admissions.length > 0) {
    try {
      const instance = pickInstance(await zoom.instances(event.zoom_event_ref), event.start_time)
      if (instance === null) {
        if (now - Date.parse(event.end_time) < REPORT_GRACE_MS) return 'waiting'
      } else {
        const rows = await zoom.report(event.zoom_event_ref, instance.uuid)
        minutes = minutesFromReport(rows, admissions)
        unmatched = unmatchedFromReport(rows, admissions)
      }
    } catch (err) {
      // A transient failure waits for the next run; a refusal settles from the webhook.
      if (!noReport(err)) throw err
    }
  }
  const source = minutes !== null ? 'report' : 'webhook'

  for (const a of admissions) {
    const value = minutes !== null ? (minutes.get(a.id) ?? 0) : minutesFromWebhook(a, event.end_time)
    const { error: writeError } = await supabase
      .from('ticket_admissions')
      .update({ participated_minutes: value, participation_source: source })
      .eq('id', a.id)
    if (writeError) throw writeError
  }
  // Kept before the stamp, so a failed write is retried on the next run; the
  // unique (event, person) index makes the retry a no-op for rows already in.
  if (unmatched.length > 0) {
    const { error: keepError } = await supabase
      .from('zoom_unmatched_participants')
      .upsert(
        unmatched.map((u) => ({ event_id: event.id, person_key: u.key, name: u.name, email: u.email, minutes: u.minutes })),
        { onConflict: 'event_id,person_key', ignoreDuplicates: true },
      )
    if (keepError) throw keepError
  }
  const { error: stampError } = await supabase
    .from('calendar_events')
    .update({ participation_settled_at: new Date(now).toISOString() })
    .eq('id', event.id)
    .is('participation_settled_at', null)
  if (stampError) throw stampError
  return source
}
