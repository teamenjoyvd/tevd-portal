import type { createServiceClient } from '@/lib/supabase/service'
import { SAME_SESSION_MS } from './participation'

type Supabase = ReturnType<typeof createServiceClient>

/** A join or leave as Zoom's webhook describes it. */
export type Presence = { webinarId: string | null; registrantId: string | null; email: string | null; at: string }
export type PresenceMatch = { ids: string[]; by: 'registrant' | 'email' | 'none' }

const NONE: PresenceMatch = { ids: [], by: 'none' }
const normalise = (email: string | null) => email?.trim().toLowerCase() || null

/**
 * 2612-DEV-1047: the places a join or leave belongs to. The webinar's event
 * nearest the time is the occurrence (a recurring webinar has one event per
 * Monday), so a person registered for several Mondays is stamped on this one
 * only. Within it: the registrant id, else the email, as the report does
 * (ADR-022). A payload without the webinar id falls back to the registrant id.
 */
export async function matchPresence(supabase: Supabase, p: Presence): Promise<PresenceMatch> {
  if (p.webinarId === null) {
    if (p.registrantId === null) return NONE
    const { data, error } = await supabase.from('ticket_admissions').select('id').eq('zoom_ref', p.registrantId)
    if (error) throw error
    return found((data ?? []).map((r) => r.id), 'registrant')
  }

  const eventId = await occurrence(supabase, p.webinarId, p.at)
  if (eventId === null) return NONE

  if (p.registrantId !== null) {
    const { data, error } = await supabase
      .from('ticket_admissions')
      .select('id')
      .eq('event_id', eventId)
      .eq('zoom_ref', p.registrantId)
    if (error) throw error
    const ids = (data ?? []).map((r) => r.id)
    if (ids.length > 0) return found(ids, 'registrant')
  }

  const email = normalise(p.email)
  if (email === null) return NONE
  // Compared in code: an email's "_" would be a wildcard in ilike.
  const { data, error } = await supabase
    .from('ticket_admissions')
    .select('id, attendee_email')
    .eq('event_id', eventId)
    .eq('mode', 'online')
  if (error) throw error
  return found((data ?? []).filter((r) => normalise(r.attendee_email) === email).map((r) => r.id), 'email')
}

const found = (ids: string[], by: PresenceMatch['by']): PresenceMatch => (ids.length > 0 ? { ids, by } : NONE)

async function occurrence(supabase: Supabase, webinarId: string, at: string): Promise<string | null> {
  const t = Date.parse(at)
  const { data, error } = await supabase
    .from('calendar_events')
    .select('id, start_time')
    .eq('zoom_event_ref', webinarId)
    .gte('start_time', new Date(t - SAME_SESSION_MS).toISOString())
    .lte('start_time', new Date(t + SAME_SESSION_MS).toISOString())
  if (error) throw error
  let best: string | null = null
  let gap = Infinity
  for (const e of data ?? []) {
    const d = Math.abs(Date.parse(e.start_time) - t)
    if (d < gap) { best = e.id; gap = d }
  }
  return best
}
