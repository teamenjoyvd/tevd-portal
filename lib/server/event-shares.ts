import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js'
import { guestStatus } from '@/lib/invites'
import { matchesJourneyFilter, type Exit, type JourneyRow, type Stage } from '@/lib/journey'

export interface EventShareFilters {
  eventId?: string | null
  status?: string | null
  method?: string | null
  from?: string | null
  to?: string | null
  q?: string | null
}

export interface EventShareGuest {
  id: string
  name: string
  // NULL for a member's row (event_journey shows member emails to admins only).
  email: string | null
  /** pending | confirmed | attended | cancelled, from the stage and exit. */
  status: string
  stage: Stage
  exit: Exit | null
  /** First in the meeting (Zoom join or door check-in), not a page load. */
  attended_at: string | null
  cancelled_at: string | null
  created_at: string
}

export interface EventShareLink {
  id: string
  token: string
  share_method: string
  /** Times the link was opened in a browser (2612-DEV-921); bots don't count. */
  opens: number
  /** Distinct visitors: per day for guests, per profile for members. */
  visitors: number
  created_at: string
  revoked_at: string | null
  event: { id: string; title: string; start_time: string } | null
  guests: EventShareGuest[]
}

function toGuest(r: JourneyRow): EventShareGuest {
  return {
    id: r.id,
    name: r.name,
    email: r.email,
    status: guestStatus(r),
    stage: r.stage,
    exit: r.exit,
    attended_at: r.in_meeting_at,
    cancelled_at: r.cancelled_at,
    created_at: r.registered_at,
  }
}

/**
 * A member's share links with the people each one brought, shared by
 * app/api/profile/event-shares/route.ts (GET) and .../export/route.ts.
 *
 * The people come from event_journey (ADR-022), one call per event the member
 * has links for, so ticket admissions and legacy registrations both count and
 * the stage is computed in one place. The status and name filters run here.
 */
export async function fetchEventShares(
  supabase: SupabaseClient,
  profileId: string,
  filters: EventShareFilters
): Promise<{ data: EventShareLink[] | null; error: PostgrestError | null }> {
  let query = supabase
    .from('event_share_links')
    .select('id, token, share_method, created_at, revoked_at, event:calendar_events ( id, title, start_time )')
    .eq('profile_id', profileId)
    .order('created_at', { ascending: false })

  if (filters.eventId) query = query.eq('event_id', filters.eventId)
  if (filters.method) query = query.eq('share_method', filters.method)
  if (filters.from) query = query.gte('created_at', filters.from)
  if (filters.to) query = query.lte('created_at', filters.to)

  const { data, error } = await query
  if (error) return { data: null, error }

  // PostgREST resolves `event:calendar_events(...)` to one object at runtime;
  // the untyped builder infers an array, so cast through unknown.
  const links = (data ?? []) as unknown as Omit<EventShareLink, 'guests' | 'opens' | 'visitors'>[]

  // Opens per link. A guest counts once a day (the hash changes daily); a
  // member once per profile across days.
  const opens = new Map<string, { opens: number; visitors: Set<string> }>()
  if (links.length > 0) {
    const { data: visits, error: visitsError } = await supabase
      .from('share_link_visits')
      .select('link_id, visit_day, visitor_hash, profile_id, opens')
      .in('link_id', links.map((l) => l.id))
    if (visitsError) return { data: null, error: visitsError }
    for (const v of (visits ?? []) as { link_id: string; visit_day: string; visitor_hash: string; profile_id: string | null; opens: number }[]) {
      const entry = opens.get(v.link_id) ?? { opens: 0, visitors: new Set<string>() }
      entry.opens += v.opens
      entry.visitors.add(v.profile_id !== null ? `p:${v.profile_id}` : `${v.visit_day}:${v.visitor_hash}`)
      opens.set(v.link_id, entry)
    }
  }

  const eventIds = [...new Set(links.map((l) => l.event?.id).filter((id): id is string => !!id))]
  const byLink = new Map<string, EventShareGuest[]>()
  for (const eventId of eventIds) {
    const { data: rows, error: rpcError } = await supabase.rpc('event_journey', {
      p_event_id: eventId,
      p_viewer: profileId,
    })
    if (rpcError) return { data: null, error: rpcError }
    for (const r of (rows ?? []) as JourneyRow[]) {
      if (!r.share_link_id) continue
      const list = byLink.get(r.share_link_id) ?? []
      list.push(toGuest(r))
      byLink.set(r.share_link_id, list)
    }
  }

  const q = filters.q?.toLowerCase()
  const result = links.map((link) => ({
    ...link,
    opens: opens.get(link.id)?.opens ?? 0,
    visitors: opens.get(link.id)?.visitors.size ?? 0,
    guests: (byLink.get(link.id) ?? []).filter(
      (g) => matchesJourneyFilter(g, filters.status ?? 'all') && (!q || g.name.toLowerCase().includes(q)),
    ),
  }))

  return { data: result, error: null }
}
