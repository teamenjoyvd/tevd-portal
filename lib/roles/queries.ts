import { SupabaseClient } from '@supabase/supabase-js'
import { Database } from '@/types/supabase'
import { SLOT_LABELS, type RoleEvent } from './types'

type BoardRow = {
  id: string
  title: string
  start_time: string
  end_time: string
  event_role_slots: { role_label: string }[]
  event_role_requests: {
    profile_id: string
    role_label: string
    status: string
    profile: { first_name: string | null; last_name: string | null } | null
  }[]
}

/**
 * The quarter's events that have role slots, with each slot's approved holder
 * and the viewer's own active request (2611-DEV-843). Cancelled events are left
 * out, as v_roles_history does since 2611-DEV-825.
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
      'id, title, start_time, end_time, event_role_slots(role_label), ' +
      'event_role_requests(profile_id, role_label, status, ' +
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

/** Pure: rows as PostgREST returns them → the board's events. Exported for tests. */
export function toRoleEvents(rows: BoardRow[], viewerProfileId: string): RoleEvent[] {
  const events: RoleEvent[] = []
  for (const row of rows) {
    const labels = new Set(row.event_role_slots.map((s) => s.role_label))
    const slots = SLOT_LABELS.filter((l) => labels.has(l)).map((label) => {
      const approved = row.event_role_requests.find((r) => r.role_label === label && r.status === 'approved')
      const name = approved
        ? `${approved.profile?.first_name ?? ''} ${approved.profile?.last_name ?? ''}`.trim()
        : ''
      return {
        label,
        holder: approved ? { profileId: approved.profile_id, name: name === '' ? '—' : name } : null,
      }
    })
    if (slots.length === 0) continue
    const mine = row.event_role_requests.find((r) => r.profile_id === viewerProfileId)
    events.push({
      id: row.id,
      title: row.title,
      start_time: row.start_time,
      end_time: row.end_time,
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
