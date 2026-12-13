import type { createServiceClient } from '@/lib/supabase/service'
import { BP_SERIES } from '@/lib/server/bp/session'
import { bpFailures, bpFunnel, bpTimeline, type JourneyRow } from '@/lib/bp-journey'

type ServiceClient = ReturnType<typeof createServiceClient>

/** An email matched case-blind, with LIKE's wildcards taken literally. */
const exactly = (email: string) => email.replace(/[\\%_]/g, (c) => `\\${c}`)

const JOURNEY = 'id, at, step, result, error_code, lead_id, device_id, visitor_hash'
const fullName = (p: { first_name: string | null; last_name: string | null } | null) =>
  p === null ? null : `${p.first_name ?? ''} ${p.last_name ?? ''}`.trim() || null

/** ADR-024 (2612-DEV-1028): the Mondays, newest first, and the members a lead can belong to. */
export async function bpOverview(supabase: ServiceClient) {
  const [sessions, owners] = await Promise.all([
    supabase.from('calendar_events').select('id, title, start_time').eq('series_key', BP_SERIES)
      .order('start_time', { ascending: false }).limit(30),
    supabase.from('profiles').select('id, first_name, last_name').in('role', ['member', 'core', 'admin'])
      .order('first_name').limit(2000),
  ])
  if (sessions.error) throw sessions.error
  if (owners.error) throw owners.error
  return {
    sessions: sessions.data,
    owners: owners.data.map((p) => ({ id: p.id, name: fullName(p) ?? '—' })),
  }
}

/** One Monday: the funnel and the failures, each failure with who it was when known. */
export async function bpSessionReport(supabase: ServiceClient, eventId: string) {
  const [journey, admissions] = await Promise.all([
    supabase.from('bp_journey').select(JOURNEY).eq('event_id', eventId).order('at').limit(20000),
    supabase.from('ticket_admissions').select('status, join_clicked_at, attended_online_at, participated_minutes')
      .eq('event_id', eventId).eq('mode', 'online'),
  ])
  if (journey.error) throw journey.error
  if (admissions.error) throw admissions.error
  const rows = journey.data as JourneyRow[]
  const failures = bpFailures(rows)
  const leadIds = [...new Set(failures.flatMap((f) => f.rows.map((r) => r.lead_id)).filter((x): x is string => x !== null))]
  const leads = leadIds.length === 0 ? [] : (await supabase.from('leads').select('id, email, name').in('id', leadIds)).data ?? []
  const byId = new Map(leads.map((l) => [l.id, l]))
  return {
    funnel: bpFunnel(rows, admissions.data),
    failures: failures.map((f) => ({
      reason: f.reason,
      count: f.count,
      rows: f.rows.slice(0, 50).map((r) => ({ at: r.at, lead: r.lead_id === null ? null : byId.get(r.lead_id) ?? null })),
    })),
  }
}

/** Leads, newest seen first; a search matches name or email. */
export async function bpLeads(supabase: ServiceClient, q: string | null) {
  let query = supabase.from('leads')
    .select('id, email, name, first_source, first_seen_at, last_seen_at, member_profile_id, owner:profiles!leads_owner_profile_id_fkey ( id, first_name, last_name )')
    .order('last_seen_at', { ascending: false }).limit(200)
  if (q) {
    const term = q.replace(/[%_,()]/g, ' ').trim()
    if (term !== '') query = query.or(`email.ilike.%${term}%,name.ilike.%${term}%`)
  }
  const { data, error } = await query
  if (error) throw error
  return data.map(({ owner, ...l }) => ({ ...l, owner_id: owner?.id ?? null, owner_name: fullName(owner) }))
}

/** One person: who they are, who invited them, and every step, oldest first. */
export async function bpLeadTimeline(supabase: ServiceClient, leadId: string) {
  const { data: lead, error } = await supabase.from('leads')
    .select('id, email, name, first_source, first_seen_at, last_seen_at, owner_profile_id, member_profile_id')
    .eq('id', leadId).maybeSingle()
  if (error) throw error
  if (lead === null) return null
  const [journey, admissions, deliveries, changes, invites] = await Promise.all([
    supabase.from('bp_journey').select(`${JOURNEY}, event:calendar_events ( title )`).eq('lead_id', leadId).order('at').limit(2000),
    supabase.from('ticket_admissions')
      .select('status, created_at, join_clicked_at, attended_online_at, participated_minutes, zoom_ref, event:calendar_events!inner ( title, series_key )')
      .ilike('attendee_email', exactly(lead.email)).eq('event.series_key', BP_SERIES).order('created_at').limit(500),
    supabase.from('notification_delivery_log').select('created_at, template, status, delivered_at, bounced_at')
      .ilike('recipient', exactly(lead.email)).order('created_at').limit(500),
    supabase.from('lead_owner_changes').select('changed_at, note, from:profiles!lead_owner_changes_from_owner_fkey ( first_name, last_name ), to:profiles!lead_owner_changes_to_owner_fkey ( first_name, last_name )')
      .eq('lead_id', leadId).order('changed_at'),
    supabase.from('lead_invites').select('first_at, member:profiles!lead_invites_profile_id_fkey ( id, first_name, last_name )').eq('lead_id', leadId).order('first_at'),
  ])
  for (const r of [journey, admissions, deliveries, changes, invites]) if (r.error) throw r.error
  const timeline = bpTimeline({
    journey: (journey.data ?? []).map(({ event, ...r }) => ({ ...(r as JourneyRow), event_title: event?.title ?? null })),
    admissions: (admissions.data ?? []).map(({ event, ...a }) => ({ ...a, event_title: event?.title ?? null })),
    deliveries: deliveries.data ?? [],
    ownerChanges: (changes.data ?? []).map((c) => ({ changed_at: c.changed_at, note: c.note, from_name: fullName(c.from), to_name: fullName(c.to) })),
  })
  return {
    lead,
    invitedBy: (invites.data ?? []).map((i) => ({ id: i.member?.id ?? null, name: fullName(i.member), first_at: i.first_at })),
    timeline,
  }
}
