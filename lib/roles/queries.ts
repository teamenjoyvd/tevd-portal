import { SupabaseClient } from '@supabase/supabase-js'
import { Database } from '@/types/supabase'
import { SLOT_LABELS, type RoleEvent } from './types'

type BoardRow = {
  id: string
  title: string
  start_time: string
  end_time: string
  location: string | null
  event_role_slots: { role_label: string }[]
  event_role_requests: {
    profile_id: string
    role_label: string
    status: string
    updated_at: string
    profile: { first_name: string | null; last_name: string | null } | null
  }[]
}

/**
 * The quarter's events that have role slots, with each slot's approved holder,
 * other members' pending requests (2611-DEV-875) and the viewer's own active
 * request (2611-DEV-843). Cancelled events are left out (2611-DEV-825). /roles
 * is core and up, so names reach only core members and admins.
 *
 * `event_role_requests` has two FKs to `profiles` (profile_id, cancelled_by),
 * so the embed needs the `profile_id` hint (docs/ai/GOTCHAS.md).
 */
export async function getQuarterEvents(
  supabase: SupabaseClient<Database>,
  year: number,
  quarter: number,
  viewerProfileId: string,
): Promise<RoleEvent[]> {
  const validatedQuarter = Math.max(1, Math.min(4, quarter))
  const validatedYear = year < 1970 || year > 2100 ? new Date().getUTCFullYear() : year
  const startMonth = (validatedQuarter - 1) * 3
  const startOfQuarter = new Date(Date.UTC(validatedYear, startMonth, 1, 0, 0, 0, 0)).toISOString()
  const startOfNextQuarter = new Date(Date.UTC(validatedYear, startMonth + 3, 1, 0, 0, 0, 0)).toISOString()

  const { data, error } = await supabase
    .from('calendar_events')
    .select(
      'id, title, start_time, end_time, location, event_role_slots(role_label), ' +
      'event_role_requests(profile_id, role_label, status, updated_at, ' +
      'profile:profiles!event_role_requests_profile_id_fkey(first_name, last_name))',
    )
    .is('cancelled_at', null)
    .in('event_role_requests.status', ['pending', 'approved'])
    .gte('start_time', startOfQuarter)
    .lt('start_time', startOfNextQuarter)
    .order('start_time', { ascending: true })

  if (error || !data) {
    if (error) console.error('[roles] quarter events query failed:', error)
    return []
  }
  return toRoleEvents(data as unknown as BoardRow[], viewerProfileId)
}

function fullName(p: { first_name: string | null; last_name: string | null } | null): string {
  const name = `${p?.first_name ?? ''} ${p?.last_name ?? ''}`.trim()
  return name === '' ? '—' : name
}

/** Pure: rows as PostgREST returns them → the board's events. Exported for tests. */
export function toRoleEvents(rows: BoardRow[], viewerProfileId: string): RoleEvent[] {
  const events: RoleEvent[] = []
  for (const row of rows) {
    const labels = new Set(row.event_role_slots.map((s) => s.role_label))
    const slots = SLOT_LABELS.filter((l) => labels.has(l)).map((label) => {
      const approved = row.event_role_requests.find((r) => r.role_label === label && r.status === 'approved')
      const requests = row.event_role_requests
        .filter((r) => r.role_label === label && r.status === 'pending' && r.profile_id !== viewerProfileId)
        .sort((a, b) => a.updated_at.localeCompare(b.updated_at))
        .map((r) => ({ profileId: r.profile_id, name: fullName(r.profile), at: r.updated_at }))
      return {
        label,
        holder: approved ? { profileId: approved.profile_id, name: fullName(approved.profile) } : null,
        requests,
      }
    })
    if (slots.length === 0) continue
    const mine = row.event_role_requests.find((r) => r.profile_id === viewerProfileId)
    events.push({
      id: row.id,
      title: row.title,
      start_time: row.start_time,
      end_time: row.end_time,
      location: row.location,
      slots,
      myRequest: mine && (mine.status === 'pending' || mine.status === 'approved')
        ? { label: mine.role_label, status: mine.status }
        : null,
    })
  }
  return events
}

export async function getParticipationHistory(
  supabase: SupabaseClient<Database>
) {
  const { data, error } = await supabase
    .from('member_roles_history')
    .select('*')
    .order('total_count', { ascending: false })

  if (error) {
    console.error('Error fetching participation history:', error)
  }
  return data ?? []
}

export async function getEventYears(
  supabase: SupabaseClient<Database>
): Promise<number[]> {
  const { data, error } = await supabase.rpc('get_event_years')
  if (error) {
    console.error('Error fetching event years:', error)
  }
  return data?.map(row => row.year) ?? []
}
