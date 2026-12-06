import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2'

import { planReconciliation, type WindowRow } from './reconcile.ts'
import { extractMeetingUrl, hideHostLinks, mentionsWebinar } from './meeting-url.ts'
import { shouldUpdateExisting } from './diff.ts'
import { sameZoomSession, uniqueMatch } from '../_shared/zoom-session-match.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

async function getGoogleAccessToken(sa: Record<string,string>): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const b64u = (o: unknown) => btoa(JSON.stringify(o)).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_')
  const header  = b64u({alg:'RS256',typ:'JWT'})
  const payload = b64u({iss:sa.client_email,scope:'https://www.googleapis.com/auth/calendar.readonly',aud:'https://oauth2.googleapis.com/token',exp:now+3600,iat:now})
  const input   = header + '.' + payload
  const key = await crypto.subtle.importKey(
    'pkcs8',
    Uint8Array.from(atob(sa.private_key.replace(/-----[^-]+-----|\\n/g,'')),c=>c.charCodeAt(0)),
    {name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},
    false,
    ['sign'],
  )
  const sigBytes = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',key,new TextEncoder().encode(input)))
  const sig = btoa(String.fromCharCode(...sigBytes)).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_')
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: {'Content-Type':'application/x-www-form-urlencoded'},
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: input + '.' + sig,
    }),
  })
  const d = await r.json()
  if (!r.ok) throw new Error(JSON.stringify(d))
  return d.access_token
}

/**
 * Return a Date whose UTC year/month/day matches the Sofia calendar date of `date`.
 * Used to compute ISO week numbers in Sofia local time rather than UTC.
 * Intl.DateTimeFormat with numeric parts is specified behaviour — safe in Deno/V8.
 */
function sofiaDateFor(date: Date): Date {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Sofia',
    year: 'numeric', month: 'numeric', day: 'numeric',
  }).formatToParts(date)
  const get = (type: string) => parseInt(parts.find(p => p.type === type)!.value, 10)
  // Date.UTC month is 0-indexed
  return new Date(Date.UTC(get('year'), get('month') - 1, get('day')))
}

function isoWeek(date: Date): number {
  const d = new Date(date)
  d.setUTCHours(0,0,0,0)
  d.setUTCDate(d.getUTCDate()+3-((d.getUTCDay()+6)%7))
  const w1 = new Date(Date.UTC(d.getUTCFullYear(),0,4))
  return 1+Math.round(((d.getTime()-w1.getTime())/86400000-3+((w1.getUTCDay()+6)%7))/7)
}

/** Strip all HTML tags and decode common HTML entities. */
function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .trim()
}

/**
 * DST-correct UTC instant of Sofia 00:00 for a 'YYYY-MM-DD' date string.
 * Mirrors lib/calendar-dates.ts sofiaMidnightUtc — Deno Edge Functions
 * cannot import from the repo, so the round-trip is duplicated here.
 */
function sofiaMidnightUtcFor(dateKey: string): Date {
  const naiveDate = new Date(`${dateKey}T00:00:00Z`)
  const sofiaWall = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Sofia',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
  }).format(naiveDate).replace(' ', 'T')
  const sofiaAsUtc = new Date(`${sofiaWall}Z`)
  const offsetMs = naiveDate.getTime() - sofiaAsUtc.getTime()
  return new Date(naiveDate.getTime() + offsetMs)
}

/** Subtract one calendar day from a 'YYYY-MM-DD' string, returning a 'YYYY-MM-DD' string. */
function previousDateKey(dateKey: string): string {
  const d = new Date(`${dateKey}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}

/**
 * Resolve start/end times for a GCal event item.
 *
 * Google returns two distinct shapes:
 *   - Timed events:   { start: { dateTime: '2026-06-15T10:00:00+02:00' }, end: { dateTime: ... } }
 *   - All-day events: { start: { date: '2026-06-15' }, end: { date: '2026-06-16' } }
 *
 * The `date` form is a bare YYYY-MM-DD string. Passing it directly to
 * new Date(...) parses it as UTC midnight, which in Sofia (UTC+2/+3) shifts
 * the event to the previous day.
 *
 * Fix: detect all-day by absence of dateTime, then resolve the true,
 * DST-correct Sofia-midnight UTC instant via sofiaMidnightUtcFor. This is
 * correct year-round, unlike a hardcoded +02:00 offset which drifts 1h
 * during EEST (May–Oct).
 *
 * Google's end.date is EXCLUSIVE (the day after the last day of the event).
 * We subtract one day on the YYYY-MM-DD string (not via runtime-local Date
 * arithmetic, which on Deno Edge runs in UTC — safe here, but the string
 * form keeps the operation explicit and TZ-independent) so a single-day
 * event stores start=Jun 15, end=Jun 15 and a two-day event stores
 * start=Jun 15, end=Jun 16.
 */
function resolveTimes(item: Record<string, unknown>): {
  startIso: string
  endIso: string
  isAllDay: boolean
} {
  const start = item.start as Record<string, string> | undefined
  const end   = item.end   as Record<string, string> | undefined

  if (start?.dateTime && end?.dateTime) {
    // Timed event — dateTime already carries timezone offset, safe to use as-is.
    return {
      startIso: new Date(start.dateTime).toISOString(),
      endIso:   new Date(end.dateTime).toISOString(),
      isAllDay: false,
    }
  }

  if (start?.date && end?.date) {
    const startIso = sofiaMidnightUtcFor(start.date).toISOString()
    const endIso = sofiaMidnightUtcFor(previousDateKey(end.date)).toISOString()
    return { startIso, endIso, isAllDay: true }
  }

  // Malformed item — fall back to empty strings so the caller can skip it.
  return { startIso: '', endIso: '', isAllDay: false }
}

/**
 * Record the outcome of a sync attempt for admin-facing observability.
 * Stored in the existing `notification_config` kv table rather than a new
 * table — reuses the pattern already used for email/in-app delivery config.
 */
async function recordSyncStatus(
  sb: SupabaseClient,
  ok: boolean,
  error: string | null,
  // Written and left-alone counts of the run (2611-DEV-770); absent on early failures.
  counts?: { upserted: number; unchanged: number; deleted: number; cancelled: number; restored: number },
): Promise<void> {
  await sb.from('notification_config').upsert(
    {
      key:   'calendar_sync_status',
      value: { last_synced_at: new Date().toISOString(), ok, error, ...counts },
    },
    { onConflict: 'key' },
  )
}

Deno.serve(async (req: Request) => {
  const secret = Deno.env.get('SYNC_SECRET')
  if (!secret) {
    return new Response(JSON.stringify({error:'Unauthorized'}), {status:401})
  }
  if (req.headers.get('x-sync-secret') !== secret) {
    return new Response(JSON.stringify({error:'Unauthorized'}), {status:401})
  }

  const sa    = Deno.env.get('GOOGLE_SERVICE_ACCOUNT')
  const calId = Deno.env.get('GOOGLE_CALENDAR_ID')
  if (!sa || !calId) {
    return new Response(JSON.stringify({error:'Missing env secrets'}), {status:500})
  }

  const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

  let token: string
  try { token = await getGoogleAccessToken(JSON.parse(sa)) }
  catch(e) {
    const detail = String(e)
    await recordSyncStatus(sb, false, detail)
    return new Response(JSON.stringify({error:'auth_failed',detail}),{status:500})
  }

  const tMin = new Date().toISOString()
  const tMax = new Date(Date.now()+180*864e5).toISOString()

  // Paginate: a single 180-day window can exceed one page (Google caps
  // maxResults at 2500; using 250 keeps individual responses light).
  // Bounded by MAX_PAGES as a defensive backstop against a misbehaving API
  // returning nextPageToken indefinitely; each request has its own timeout
  // so a hung response can't block the function forever.
  const MAX_PAGES = 50
  const items: Record<string,unknown>[] = []
  let pageToken: string | undefined
  let pageCount = 0
  do {
    if (++pageCount > MAX_PAGES) {
      const detail = `exceeded ${MAX_PAGES} pages`
      await recordSyncStatus(sb, false, detail)
      return new Response(JSON.stringify({error:'calendar_api_failed',detail}),{status:500})
    }

    const url = new URL('https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(calId) + '/events')
    url.searchParams.set('timeMin', tMin)
    url.searchParams.set('timeMax', tMax)
    url.searchParams.set('singleEvents', 'true')
    url.searchParams.set('orderBy', 'startTime')
    url.searchParams.set('maxResults', '250')
    url.searchParams.set('showDeleted', 'true')
    // Required to receive conferenceData (Google Meet links) in the response
    url.searchParams.set('conferenceDataVersion', '1')
    if (pageToken) url.searchParams.set('pageToken', pageToken)

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15_000)
    let calRes: Response
    try {
      calRes = await fetch(url.toString(), {headers: {Authorization: 'Bearer ' + token}, signal: controller.signal})
    } catch(e) {
      const detail = String(e)
      await recordSyncStatus(sb, false, detail)
      return new Response(JSON.stringify({error:'calendar_api_failed',detail}),{status:500})
    } finally {
      clearTimeout(timeout)
    }
    if (!calRes.ok) {
      const detail = await calRes.text()
      await recordSyncStatus(sb, false, detail)
      return new Response(JSON.stringify({error:'calendar_api_failed',detail}),{status:500})
    }
    const page = await calRes.json()
    items.push(...((page.items ?? []) as Record<string,unknown>[]))
    pageToken = page.nextPageToken
  } while (pageToken)

  const fetchedIds     = new Set(items.map(i => String(i.id)))
  const cancelledIds   = new Set(items.filter(i => i.status === 'cancelled').map(i => String(i.id)))
  const activeItems    = items.filter(i => i.status !== 'cancelled')

  // Bulk-fetch existing rows in the sync window once, instead of a
  // select-then-write round trip per event. Doubles as: (a) the new-vs-
  // existing diff for the notification fan-out, (b) the stale-row set for
  // reconciliation (rows Google no longer returns at all, bounded to this
  // window).
  // Overlap check (mirrors Google's timeMin/timeMax semantics: an event
  // matches the window if it hasn't ended before tMin and hasn't started
  // after tMax) — a start_time-only bound would miss already-started,
  // still-ongoing events and misclassify them as new on every sync.
  // Not paginated beyond Supabase's 1000-row default: this table holds one
  // team calendar's events, and a 180-day window realistically never
  // approaches that row count — adding keyset pagination here would be
  // disproportionate complexity for this scope.
  // `id` and `source` are selected for reconciliation (2608-DEV-764): `id` is
  // what guest_registrations.event_id points at, and `source` is what keeps the
  // sync from deleting rows it does not own. The synced columns are selected so
  // an unchanged event is not rewritten (2611-DEV-770).
  const {data:existingRows, error:existingRowsError} = await sb
    .from('calendar_events')
    // Keep the synced columns in step with SYNCED_FIELDS (diff.ts).
    .select('id, google_event_id, source, cancelled_at, cancelled_source, title, description, meeting_url, location, start_time, end_time, week_number, is_all_day')
    .gte('end_time', tMin)
    .lte('start_time', tMax)
    .not('google_event_id', 'is', null)
  if (existingRowsError) {
    const detail = existingRowsError.message
    await recordSyncStatus(sb, false, detail)
    return new Response(JSON.stringify({error:'existing_rows_lookup_failed',detail}),{status:500})
  }
  const windowRows: WindowRow[] = (existingRows ?? []).map(r => ({
    id:              r.id as string,
    google_event_id: r.google_event_id as string,
    source:          (r.source ?? 'google') as string,
    cancelled_at:    (r.cancelled_at ?? null) as string | null,
    cancelled_source: (r.cancelled_source ?? null) as string | null,
  }))
  // Deliberately NOT filtered by source: this set feeds the new-vs-existing
  // diff, whose only job is to match the upsert's `onConflict: google_event_id`.
  // A row that already holds this google_event_id is an update whatever its
  // source, and treating it as new would overwrite its category/access_roles.
  // Source filtering belongs to deletion, and happens in planReconciliation.
  const existingIds = new Set(windowRows.map(r => r.google_event_id))
  const storedById = new Map(
    (existingRows ?? []).map(r => [r.google_event_id as string, r as Record<string, unknown>]),
  )
  let unchanged = 0

  // 2611-DEV-851: Zoom writes each webinar session into this calendar too. A
  // linked Zoom session that has no Google event yet takes over the new Google
  // event, instead of the sync inserting a second event for the same session.
  // Only new events are matched; deletion and cancellation are unchanged.
  const {data:zoomRows, error:zoomRowsError} = await sb
    .from('calendar_events')
    .select('id, title, start_time, zoom_event_ref')
    .eq('source', 'zoom')
    .is('google_event_id', null)
    .is('cancelled_at', null)
    .not('zoom_event_ref', 'is', null)
    .gte('end_time', tMin)
    .lte('start_time', tMax)
  if (zoomRowsError) {
    const detail = zoomRowsError.message
    await recordSyncStatus(sb, false, detail)
    return new Response(JSON.stringify({error:'zoom_rows_lookup_failed',detail}),{status:500})
  }
  type ZoomCandidate = { id: string; title: string; start_time: string; zoom_event_ref: string }
  const zoomCandidates: ZoomCandidate[] = (zoomRows ?? []).map((r: Record<string, unknown>) => ({
    id: r.id as string, title: r.title as string, start_time: r.start_time as string, zoom_event_ref: r.zoom_event_ref as string,
  }))
  // Every webinar the portal has imported, past sessions included.
  const {data:importedRows, error:importedError} = await sb
    .from('calendar_events')
    .select('zoom_event_ref')
    .eq('source', 'zoom')
    .not('zoom_event_ref', 'is', null)
  if (importedError) {
    const detail = importedError.message
    await recordSyncStatus(sb, false, detail)
    return new Response(JSON.stringify({error:'zoom_rows_lookup_failed',detail}),{status:500})
  }
  const importedWebinars = [...new Set((importedRows ?? []).map((r: Record<string, unknown>) => String(r.zoom_event_ref)))]
  let skippedZoomCopies = 0
  const claimedZoom = new Set<string>()
  const zoomClaims: { id: string; payload: Record<string,unknown> }[] = []

  const newRows: Record<string,unknown>[] = []
  const updateRows: Record<string,unknown>[] = []
  const errors: string[] = []

  for (const item of activeItems) {
    const { startIso, endIso, isAllDay } = resolveTimes(item)
    if (!startIso || !endIso) continue

    const st = new Date(startIso)
    const personal = String(item.summary??'').includes('[Personal]') || String(item.description??'').includes('[Personal]')

    // Zoom host start links never reach the portal (2612-DEV-974).
    const rawDesc    = item.description ? hideHostLinks(String(item.description)) : null
    const meetingUrl = hideHostLinks(extractMeetingUrl(item, rawDesc))
    const cleanDesc  = rawDesc ? (stripHtml(rawDesc) || null) : null
    const location   = typeof item.location === 'string' && item.location ? hideHostLinks(item.location) : null
    const itemId     = String(item.id)

    const eventPayload: Record<string,unknown> = {
      google_event_id: itemId,
      title:       String(item.summary ?? 'Untitled'),
      description: cleanDesc,
      meeting_url: meetingUrl,
      location:    location,
      start_time:  startIso,
      end_time:    endIso,
      week_number: isoWeek(sofiaDateFor(st)),
      is_all_day:  isAllDay,
    }

    const zoomMatch = existingIds.has(itemId) ? null : uniqueMatch(
      zoomCandidates.filter(z => !claimedZoom.has(z.id)),
      z => sameZoomSession({ title: String(item.summary ?? ''), start_time: startIso, meeting_url: meetingUrl, description: cleanDesc, location }, z),
    )
    if (zoomMatch) {
      // The Zoom row keeps its source, category, access_roles, ticketing and content.
      claimedZoom.add(zoomMatch.id)
      // Only the link: Zoom owns the content (2611-DEV-865).
      zoomClaims.push({ id: zoomMatch.id, payload: { google_event_id: itemId } })
    } else if (!existingIds.has(itemId) && mentionsWebinar([meetingUrl, cleanDesc, location], importedWebinars)) {
      // Zoom's own copy of an imported webinar that matched no session (moved,
      // or its session already linked): Zoom is the source (ADR-023), so no
      // second event is made from it (2612-DEV-974).
      skippedZoomCopies++
    } else if (!existingIds.has(itemId)) {
      // New event: full row including category and access_roles.
      newRows.push({
        ...eventPayload,
        // Declared, not left to the column default, so ownership is explicit
        // in the write that creates the row (2608-DEV-764).
        source:       'google',
        category:     personal ? 'Personal' : 'N21',
        access_roles: personal ? ['member','core','admin'] : ['admin','core','member','guest'],
      })
    } else {
      // Existing event: category and access_roles intentionally omitted —
      // a batch upsert only touches columns present across the whole batch,
      // so keeping this row's keys distinct from `newRows` (no category key
      // at all) preserves any admin customisation post-initial-sync.
      // Only when a synced field changed (2611-DEV-770): an UPDATE with equal
      // values still writes a row version and fires the reminder trigger.
      // A linked Zoom row is left to Zoom (2611-DEV-865).
      if (!shouldUpdateExisting(storedById.get(itemId), eventPayload)) unchanged++
      else updateRows.push(eventPayload)
    }
  }

  // newEvents drives the member notification fan-out below — only count
  // events actually written, never events merely attempted (a failed batch
  // upsert must not still tell members "N new events added").
  let upserted = 0
  let newEvents = 0
  if (newRows.length) {
    const {error} = await sb.from('calendar_events').upsert(newRows, { onConflict: 'google_event_id' })
    if (error) errors.push('new_events upsert: ' + error.message)
    else { upserted += newRows.length; newEvents = newRows.length }
  }
  if (updateRows.length) {
    const {error} = await sb.from('calendar_events').upsert(updateRows, { onConflict: 'google_event_id' })
    if (error) errors.push('existing_events upsert: ' + error.message)
    else upserted += updateRows.length
  }
  // Not counted as new: the session was already on the calendar.
  let joinedZoom = 0
  for (const claim of zoomClaims) {
    const {error} = await sb.from('calendar_events').update(claim.payload).eq('id', claim.id).is('google_event_id', null)
    if (error) errors.push('zoom_session ' + claim.id + ': ' + error.message)
    else joinedZoom++
  }

  // Cancellations (2611-DEV-828). Only events Google explicitly returned as
  // cancelled are acted on: `showDeleted=true` means a real deletion always
  // arrives as `status: 'cancelled'`, so a row Google merely did not return is
  // reported and left alone (2608-DEV-764). Each goes to cancel_event, which
  // deletes it if nobody is attached and otherwise marks it cancelled with a
  // 30-minute grace period; the event-cancellations job then tells everyone.
  // The upserts above never write cancelled_at or cancelled_source; only
  // restore_event clears them.
  const plan = planReconciliation(windowRows, fetchedIds, cancelledIds)

  // The caller is pg_cron via net.http_post, which discards the response body,
  // so the function log is the only place these are ever read. Not an error:
  // absence is usually a window-edge artefact and always harmless.
  if (plan.absent.length) {
    console.warn(
      '[reconcile] ' + plan.absent.length + ' window row(s) absent from the Google ' +
      'response; kept: ' + plan.absent.map(r => r.google_event_id).join(', ')
    )
  }

  // One call per event, so one failure leaves the others reconciled.
  let deletedCount = 0
  let cancelledCount = 0
  for (const row of plan.cancelled) {
    const {data, error} = await sb.rpc('cancel_event', { p_event_id: row.id, p_source: 'google' })
    if (error) errors.push('cancel_event ' + row.google_event_id + ': ' + error.message)
    else if (data === 'deleted') deletedCount++
    else if (data === 'cancelled') cancelledCount++
  }

  // Google brought back an event it had cancelled. Inside the grace period
  // this undoes everything; after finalisation the notices already went out.
  let restoredCount = 0
  for (const row of plan.restore) {
    const {data, error} = await sb.rpc('restore_event', { p_event_id: row.id })
    if (error) errors.push('restore_event ' + row.google_event_id + ': ' + error.message)
    else if (data === 'restored') restoredCount++
  }

  if (newEvents > 0) {
    const {data:profiles} = await sb.from('profiles').select('id').in('role',['member','core','admin'])
    if (profiles?.length) {
      await sb.from('member_notifications').insert(
        profiles.map((p:{id:string}) => ({
          profile_id: p.id,
          type:       'event_fetched',
          title:      'New events added',
          message:    newEvents + ' new event' + (newEvents > 1 ? 's' : '') + ' added to the calendar.',
          action_url: '/calendar',
        }))
      )
    }
  }

  await recordSyncStatus(sb, errors.length === 0, errors.length ? errors.join('; ') : null, {
    upserted, unchanged, deleted: deletedCount, cancelled: cancelledCount, restored: restoredCount,
  })

  return new Response(JSON.stringify({
    upserted,
    unchanged,
    new_events: newEvents,
    joined_zoom: joinedZoom,
    skipped_zoom_copies: skippedZoomCopies,
    deleted: deletedCount,
    cancelled: cancelledCount,
    restored: restoredCount,
    // Reported for diagnosis, never acted on (2608-DEV-764). A non-empty
    // `absent` list on a healthy calendar means the window bounds and Google's
    // response disagree — investigate, do not delete.
    absent:        plan.absent.map(r => r.google_event_id),
    skipped_foreign: plan.foreign.length,
    errors,
  }), {
    headers: {'Content-Type': 'application/json'},
  })
})
