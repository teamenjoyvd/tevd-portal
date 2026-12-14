import type { createServiceClient } from '@/lib/supabase/service'
import type { Database } from '@/types/supabase'
import { ALL_ROLES } from '@/lib/roles'
import { toSofiaLocalInput } from '@/lib/format'
import { countRegistrants, getWebinar, updateWebinarSettings, ZoomError, type ZoomWebinar } from './client'
import { sameZoomSession, uniqueMatch } from './session-match'
import { discoverWebinars } from './discovery'
import { NO_REGISTRATION, ONE_OFF, RECURRING_FIXED, refusalReason, settingsFix } from './refusal'

type ServiceClient = ReturnType<typeof createServiceClient>
type EventInsert = Database['public']['Tables']['calendar_events']['Insert']
type GoogleCandidate = { id: string; title: string; start_time: string; meeting_url: string | null; description: string | null; location: string | null }

/** ADR-020: what a linked webinar costs until an admin says otherwise. */
export const DEFAULT_PRICE_CENTS = 500
/** Validity of the default single of a new series; the seeded Tuesday products use the same. */
const DEFAULT_SERIES_VALIDITY_DAYS = 60

export type SeriesConfig = {
  eventRef: string
  /** Null for a one-off webinar, required for a recurring one. */
  seriesKey: string | null
  eventType: Database['public']['Enums']['event_type']
  inPersonCapacity: number | null
  onlineCapacity: number | null
}

export type ImportResult =
  | { ok: false; code: 'not_recurring' | 'wrong_settings' | 'has_registrants' | 'other_series' | 'needs_series' }
  | {
      ok: true
      /** One-off webinars have a single session and never run low. */
      recurring: boolean
      created: number
      updated: number
      /** Sessions that took over the Google Calendar event Zoom wrote for them. */
      merged: number
      /** Future sessions left after the import. */
      future: number
      /** Ours but no longer in Zoom: never deleted, an admin resolves them. */
      vanished: { id: string; title: string; start_time: string }[]
    }

type Session = { ref: string; start: string; end: string }

function sessionsOf(webinar: ZoomWebinar, eventRef: string): Session[] {
  const span = (start: string, minutes: number) => ({
    start: new Date(start).toISOString(),
    end: new Date(Date.parse(start) + minutes * 60_000).toISOString(),
  })
  if (webinar.type === ONE_OFF) {
    if (webinar.start_time === undefined || webinar.duration === undefined) return []
    // The webinar's own id is the session ref; the Zoom client sends no occurrence id for it.
    return [{ ref: eventRef, ...span(webinar.start_time, webinar.duration) }]
  }
  return webinar.occurrences
    .filter((o) => o.status === 'available')
    .map((o) => ({ ref: o.occurrence_id, ...span(o.start_time, o.duration) }))
}

/** ISO week of the Sofia date, as the Google sync computes it. */
export function isoWeek(iso: string): number {
  const d = new Date(`${toSofiaLocalInput(iso).slice(0, 10)}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 3 - ((d.getUTCDay() + 6) % 7))
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4))
  return 1 + Math.round(((d.getTime() - firstThursday.getTime()) / 86_400_000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7)
}

const sameInstant = (a: string, b: string) => Date.parse(a) === Date.parse(b)

/**
 * Idempotent. Never deletes a calendar event.
 * ADR-017 amendment: on these rows Zoom owns title, description and times, so
 * every import copies them again; the site owns everything else.
 * Writes to Zoom only with `fixSettings` (an admin's import, 2612-DEV-976):
 * the registration settings the portal needs, then reads the webinar again.
 * The daily and webhook re-reads never pass it.
 */
export async function importSeries(
  supabase: ServiceClient,
  input: SeriesConfig,
  options: { fixSettings?: boolean } = {},
): Promise<ImportResult> {
  let webinar = await getWebinar(input.eventRef)
  const fix = options.fixSettings ? settingsFix(webinar) : null
  if (fix !== null) {
    // ADR-017: changing registration_type is assumed to drop every registration.
    // 2612-DEV-1044: with registration off (approval_type 2) there is nobody to
    // drop, and Zoom refuses the registrant lookup, so it is not made.
    const registrationOn = webinar.settings.approval_type !== NO_REGISTRATION
    if (fix.registration_type !== undefined && registrationOn && (await countRegistrants(input.eventRef)) > 0) {
      return { ok: false, code: 'has_registrants' }
    }
    await updateWebinarSettings(input.eventRef, fix)
    webinar = await getWebinar(input.eventRef)
  }
  const refused = refusalReason(webinar)
  if (refused === 'type') return { ok: false, code: 'not_recurring' }
  if (refused !== null) return { ok: false, code: 'wrong_settings' }
  const recurring = webinar.type === RECURRING_FIXED
  if (recurring && input.seriesKey === null) return { ok: false, code: 'needs_series' }
  const config = recurring ? input : { ...input, seriesKey: null }
  const title = webinar.topic
  const description = webinar.agenda?.trim() || null

  const { data: existing, error } = await supabase
    .from('calendar_events')
    .select('id, title, description, start_time, end_time, series_key, zoom_session_ref, tickets_cancelled_at')
    .eq('zoom_event_ref', config.eventRef)
  if (error) throw error
  if (existing.some((row) => row.series_key !== config.seriesKey)) return { ok: false, code: 'other_series' }

  const now = Date.now()
  const sessions = sessionsOf(webinar, config.eventRef).filter((s) => Date.parse(s.end) > now)

  // 2611-DEV-851: Zoom writes each session into Google Calendar too, and the
  // Google sync may have imported it already. Such a session takes over that
  // row (same id, so registrations and role requests stay attached) instead of
  // becoming a second event.
  const byRef = new Map(existing.map((row) => [row.zoom_session_ref, row]))
  const newStarts = sessions.filter((s) => !byRef.has(s.ref)).map((s) => s.start)
  let googleRows: GoogleCandidate[] = []
  if (newStarts.length > 0) {
    const { data, error: googleError } = await supabase
      .from('calendar_events')
      .select('id, title, start_time, meeting_url, description, location')
      .eq('source', 'google')
      .is('zoom_event_ref', null)
      .is('cancelled_at', null)
      .in('start_time', newStarts)
    if (googleError) throw googleError
    googleRows = data
  }
  const claimed = new Set<string>()
  const inserts: EventInsert[] = []
  let updated = 0
  let merged = 0
  for (const s of sessions) {
    const row = byRef.get(s.ref)
    const google =
      row === undefined
        ? uniqueMatch(
            googleRows.filter((g) => !claimed.has(g.id)),
            (g) => sameZoomSession(g, { title: webinar.topic, start_time: s.start, zoom_event_ref: config.eventRef }),
          )
        : null
    if (google !== null) {
      claimed.add(google.id)
      const { error: mergeError } = await supabase
        .from('calendar_events')
        .update({
          source: 'zoom',
          title,
          description,
          series_key: config.seriesKey,
          zoom_event_ref: config.eventRef,
          zoom_session_ref: s.ref,
          event_type: config.eventType,
          in_person_capacity: config.inPersonCapacity,
          online_capacity: config.onlineCapacity,
          allow_guest_registration: false,
        })
        .eq('id', google.id)
        // Only while it is still an unclaimed Google row. If a concurrent run got
        // there first nothing changes here, and the next run sees the session.
        .eq('source', 'google')
        .is('zoom_event_ref', null)
      if (mergeError) throw mergeError
      merged++
    } else if (row === undefined) {
      inserts.push({
        title,
        description,
        start_time: s.start,
        end_time: s.end,
        week_number: isoWeek(s.start),
        source: 'zoom',
        series_key: config.seriesKey,
        zoom_event_ref: config.eventRef,
        zoom_session_ref: s.ref,
        event_type: config.eventType,
        in_person_capacity: config.inPersonCapacity,
        online_capacity: config.onlineCapacity,
        access_roles: [...ALL_ROLES],
        // Zoom sessions take registrations through their ticket product.
        allow_guest_registration: false,
      })
    } else if (
      !sameInstant(row.start_time, s.start) ||
      !sameInstant(row.end_time, s.end) ||
      row.title !== title ||
      row.description !== description
    ) {
      const { error: updateError } = await supabase
        .from('calendar_events')
        .update({ title, description, start_time: s.start, end_time: s.end, week_number: isoWeek(s.start) })
        .eq('id', row.id)
      if (updateError) throw updateError
      updated++
    }
  }
  if (inserts.length > 0) {
    const { error: insertError } = await supabase
      .from('calendar_events')
      .upsert(inserts, { onConflict: 'zoom_event_ref,zoom_session_ref', ignoreDuplicates: true })
    if (insertError) throw insertError
  }

  await ensureDefaultProduct(supabase, config)

  const live = new Set(sessions.map((s) => s.ref))
  const vanished = existing
    .filter(
      (row) =>
        // Zoom may stop listing a session once it has started.
        Date.parse(row.start_time) > now &&
        row.tickets_cancelled_at === null &&
        (row.zoom_session_ref === null || !live.has(row.zoom_session_ref)),
    )
    .map(({ id, title, start_time }) => ({ id, title, start_time }))

  return {
    ok: true,
    recurring,
    created: inserts.length,
    updated,
    merged,
    future: sessions.filter((s) => Date.parse(s.start) > now).length,
    vanished,
  }
}

/**
 * ADR-024 (2612-DEV-1025): a series whose only live product is free registration
 * (Monday) sells nothing. A paid product left on one of its sessions, from an
 * earlier one-off link or an admin's price, would keep that session selling, so
 * linking the series switches it off. Places already bought stay valid.
 */
export async function keepFreeSeriesFree(supabase: ServiceClient, seriesKey: string): Promise<number> {
  const { data: series, error } = await supabase.from('ticket_products').select('kind, active').eq('series_key', seriesKey)
  if (error) throw error
  const free = series.some((p) => p.kind === 'free_registration' && p.active)
  const paid = series.some((p) => p.kind !== 'free_registration' && p.active)
  if (!free || paid) return 0
  const { data: events, error: eventsError } = await supabase.from('calendar_events').select('id').eq('series_key', seriesKey)
  if (eventsError) throw eventsError
  if (events.length === 0) return 0
  const { data: off, error: offError } = await supabase
    .from('ticket_products')
    .update({ active: false })
    .in('event_id', events.map((e) => e.id))
    .not('kind', 'eq', 'free_registration')
    .eq('active', true)
    .select('id')
  if (offError) throw offError
  return off.length
}

/**
 * ADR-020: a linked webinar is on sale at €5 straight away. A one-off gets a
 * per-event single; a series with no product of any kind gets a series single.
 * Existing products are never changed, so a price or "free" an admin set stays.
 */
async function ensureDefaultProduct(supabase: ServiceClient, config: SeriesConfig): Promise<void> {
  if (config.seriesKey !== null) {
    const { data, error } = await supabase.from('ticket_products').select('id').eq('series_key', config.seriesKey).limit(1)
    if (error) throw error
    if (data.length > 0) {
      await keepFreeSeriesFree(supabase, config.seriesKey)
      return
    }
    await insertProduct(supabase, {
      kind: 'single', series_key: config.seriesKey, price_cents: DEFAULT_PRICE_CENTS, entries: 1, validity_days: DEFAULT_SERIES_VALIDITY_DAYS,
    })
    return
  }

  const { data: events, error } = await supabase.from('calendar_events').select('id').eq('zoom_event_ref', config.eventRef)
  if (error) throw error
  if (events.length === 0) return
  const { data: priced, error: pricedError } = await supabase
    .from('ticket_products')
    .select('event_id')
    .in('event_id', events.map((e) => e.id))
  if (pricedError) throw pricedError
  const has = new Set(priced.map((p) => p.event_id))
  const missing = events.filter((e) => !has.has(e.id))
  if (missing.length === 0) return
  for (const e of missing) {
    await insertProduct(supabase, { kind: 'single', event_id: e.id, price_cents: DEFAULT_PRICE_CENTS, entries: 1 })
  }
}

/**
 * 2612-DEV-982: a plain insert, not an upsert. The unique indexes on
 * ticket_products are partial (WHERE event_id / series_key IS NOT NULL), and
 * PostgREST's ON CONFLICT cannot name a partial index, so the upsert was
 * refused (42P10) and no webinar could be linked. A unique violation means a
 * concurrent import made the product already, which is what we wanted.
 */
async function insertProduct(supabase: ServiceClient, row: Database['public']['Tables']['ticket_products']['Insert']) {
  const { error } = await supabase.from('ticket_products').insert(row)
  if (error && error.code !== '23505') throw error
}

const LOW_SESSIONS = 3
/** A one-off webinar is re-imported until a day after it ends. */
const ONE_OFF_KEEP_MS = 86_400_000

/** Daily job: re-imports every linked series and tells admins what needs a person. */
export async function importAllSeries(supabase: ServiceClient): Promise<{ series: number; problems: number }> {
  const { data, error } = await supabase
    .from('calendar_events')
    .select('zoom_event_ref, zoom_session_ref, series_key, end_time, event_type, in_person_capacity, online_capacity')
    .eq('source', 'zoom')
    .not('zoom_event_ref', 'is', null)
    .order('start_time', { ascending: false })
  if (error) throw error

  // The newest row of a series carries its current type and capacities.
  const series = new Map<string, SeriesConfig>()
  const now = Date.now()
  for (const row of data) {
    if (row.zoom_event_ref === null || series.has(row.zoom_event_ref)) continue
    // A one-off's session is the webinar itself. It can carry a series, so its
    // attendees count as returning; that never brings it back here.
    const oneOff = row.series_key === null || row.zoom_session_ref === row.zoom_event_ref
    if (oneOff && Date.parse(row.end_time) < now - ONE_OFF_KEEP_MS) continue
    series.set(row.zoom_event_ref, {
      eventRef: row.zoom_event_ref,
      seriesKey: row.series_key,
      eventType: row.event_type ?? 'hybrid',
      inPersonCapacity: row.in_person_capacity,
      onlineCapacity: row.online_capacity,
    })
  }

  const messages: string[] = []
  for (const config of series.values()) messages.push(...(await reimport(supabase, config)))

  // 2612-DEV-917: webinars nobody has linked yet. A failure here never stops the import.
  try {
    const found = await discoverWebinars(supabase)
    if (found.firstSeen > 0) messages.push(`${found.firstSeen} new Zoom webinar(s) found; import or ignore them under Needs attention.`)
  } catch (err) {
    console.error('[zoom] discovery failed', err instanceof Error ? err.name : 'error')
  }

  await alertAdmins(supabase, messages)
  return { series: series.size, problems: messages.length }
}

/** Re-reads one linked webinar from Zoom; returns what needs a person, if anything. */
export async function reimport(supabase: ServiceClient, config: SeriesConfig): Promise<string[]> {
  const name = config.seriesKey ?? `webinar ${config.eventRef}`
  try {
    const result = await importSeries(supabase, config)
    if (!result.ok) return [`${name}: Zoom settings no longer allow tickets (${result.code}).`]
    const messages: string[] = []
    if (result.recurring && result.future < LOW_SESSIONS) messages.push(`${name}: only ${result.future} future Zoom sessions left.`)
    if (result.vanished.length > 0) messages.push(`${name}: ${result.vanished.length} session(s) no longer exist in Zoom.`)
    return messages
  } catch (err) {
    console.error('[zoom] import failed', name, err instanceof Error ? err.name : 'error')
    return [`${name}: the Zoom import failed${err instanceof ZoomError ? ` (${err.status})` : ''}.`]
  }
}

/**
 * 2612-DEV-972: the series settings of a linked webinar, from its newest row
 * (which carries the current type and capacities). Null when not linked.
 */
export async function linkedConfig(supabase: ServiceClient, eventRef: string): Promise<SeriesConfig | null> {
  const { data, error } = await supabase
    .from('calendar_events')
    .select('zoom_event_ref, series_key, event_type, in_person_capacity, online_capacity')
    .eq('source', 'zoom')
    .eq('zoom_event_ref', eventRef)
    .order('start_time', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) throw error
  if (data === null) return null
  return {
    eventRef,
    seriesKey: data.series_key,
    eventType: data.event_type ?? 'hybrid',
    inPersonCapacity: data.in_person_capacity,
    onlineCapacity: data.online_capacity,
  }
}

/** One in-app notice to every admin. Nothing when there is nothing to say. */
export async function alertAdmins(supabase: ServiceClient, messages: string[]): Promise<void> {
  if (messages.length === 0) return
  const { data: admins, error: adminsError } = await supabase.from('profiles').select('id').eq('role', 'admin')
  if (adminsError) throw adminsError
  const { error: notifyError } = await supabase.from('member_notifications').insert(
    admins.map((a) => ({
      profile_id: a.id,
      type: 'ticket_alert' as const,
      title: 'Zoom sessions need attention',
      message: messages.join(' '),
      action_url: '/admin/calendar',
    })),
  )
  if (notifyError) throw notifyError
}
