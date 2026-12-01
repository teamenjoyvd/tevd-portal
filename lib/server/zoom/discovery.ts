import type { createServiceClient } from '@/lib/supabase/service'
import { getWebinar, listUpcomingWebinars } from './client'
import { refusalReason } from './refusal'

type ServiceClient = ReturnType<typeof createServiceClient>

export type DiscoveryStatus = 'new' | 'ignored' | 'imported' | 'refused'
export type DiscoveryReason = 'type' | 'registration' | 'approval'
export type DiscoveryResult = { seen: number; firstSeen: number; fresh: number; refused: number }

/**
 * 2612-DEV-917: record every upcoming webinar on the Zoom account, so a new one
 * reaches an admin. Imports nothing: the account may host webinars not meant
 * for the portal. Linked webinars become 'imported'; ones Zoom's settings keep
 * out become 'refused' with the reason; an ignored one stays ignored.
 */
export async function discoverWebinars(supabase: ServiceClient, now = new Date()): Promise<DiscoveryResult> {
  const webinars = await listUpcomingWebinars()
  if (webinars.length === 0) return { seen: 0, firstSeen: 0, fresh: 0, refused: 0 }
  const ids = webinars.map((w) => w.id)

  const [linkedRes, knownRes] = await Promise.all([
    supabase.from('calendar_events').select('zoom_event_ref').in('zoom_event_ref', ids),
    supabase.from('zoom_webinar_discoveries').select('webinar_id, status').in('webinar_id', ids),
  ])
  if (linkedRes.error) throw linkedRes.error
  if (knownRes.error) throw knownRes.error
  const linked = new Set(linkedRes.data.map((r) => r.zoom_event_ref))
  const known = new Map(knownRes.data.map((r) => [r.webinar_id, r.status as DiscoveryStatus]))

  const stamp = now.toISOString()
  const rows: {
    webinar_id: string; topic: string; webinar_type: number; start_time: string | null
    status: DiscoveryStatus; reason: DiscoveryReason | null; last_seen_at: string
  }[] = []
  for (const w of webinars) {
    const base = { webinar_id: w.id, topic: w.topic, webinar_type: w.type, start_time: w.start_time ?? null, last_seen_at: stamp }
    if (linked.has(w.id)) { rows.push({ ...base, status: 'imported', reason: null }); continue }
    // An admin said no: don't ask Zoom about it again.
    if (known.get(w.id) === 'ignored') { rows.push({ ...base, status: 'ignored', reason: null }); continue }
    // The list carries no settings, so each unlinked webinar is read once per run.
    const reason = refusalReason(await getWebinar(w.id))
    rows.push({ ...base, status: reason === null ? 'new' : 'refused', reason })
  }

  const { error } = await supabase.from('zoom_webinar_discoveries').upsert(rows, { onConflict: 'webinar_id' })
  if (error) throw error
  return {
    seen: rows.length,
    firstSeen: rows.filter((r) => !known.has(r.webinar_id) && (r.status === 'new' || r.status === 'refused')).length,
    fresh: rows.filter((r) => r.status === 'new').length,
    refused: rows.filter((r) => r.status === 'refused').length,
  }
}

/** An admin hides a webinar from Needs attention, or brings it back. Never touches an imported one. */
export async function setIgnored(supabase: ServiceClient, webinarId: string, ignored: boolean): Promise<boolean> {
  const { data, error } = await supabase
    .from('zoom_webinar_discoveries')
    .update({ status: ignored ? 'ignored' : 'new', reason: null })
    .eq('webinar_id', webinarId)
    .in('status', ignored ? ['new', 'refused'] : ['ignored'])
    .select('webinar_id')
    .maybeSingle()
  if (error) throw error
  return data !== null
}

/** Linking a webinar settles its discovery straight away, without waiting for the next run. */
export async function markImported(supabase: ServiceClient, webinarId: string): Promise<void> {
  const { error } = await supabase
    .from('zoom_webinar_discoveries')
    .update({ status: 'imported', reason: null })
    .eq('webinar_id', webinarId)
  if (error) throw error
}

/**
 * 2612-DEV-972: Zoom said a webinar nobody has linked was created or changed.
 * Its Needs attention entry is written at once instead of at the next daily
 * run. An ignored one stays ignored (only its topic and time follow Zoom).
 */
export async function discoverOne(supabase: ServiceClient, webinarId: string, now = new Date()): Promise<DiscoveryStatus> {
  const { data: known, error: knownError } = await supabase
    .from('zoom_webinar_discoveries')
    .select('status')
    .eq('webinar_id', webinarId)
    .maybeSingle()
  if (knownError) throw knownError
  const webinar = await getWebinar(webinarId)
  const ignored = known?.status === 'ignored'
  const reason = ignored ? null : refusalReason(webinar)
  const status: DiscoveryStatus = ignored ? 'ignored' : reason === null ? 'new' : 'refused'
  const { error } = await supabase.from('zoom_webinar_discoveries').upsert(
    [{
      webinar_id: webinarId,
      topic: webinar.topic,
      webinar_type: webinar.type,
      start_time: webinar.start_time ?? webinar.occurrences[0]?.start_time ?? null,
      status,
      reason,
      last_seen_at: now.toISOString(),
    }],
    { onConflict: 'webinar_id' },
  )
  if (error) throw error
  return status
}

/** Deleted in Zoom before anyone linked it: nothing left to import or ignore. */
export async function forgetWebinar(supabase: ServiceClient, webinarId: string): Promise<void> {
  const { error } = await supabase
    .from('zoom_webinar_discoveries')
    .delete()
    .eq('webinar_id', webinarId)
    .in('status', ['new', 'refused', 'ignored'])
  if (error) throw error
}
