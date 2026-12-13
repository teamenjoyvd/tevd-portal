import type { createServiceClient } from '@/lib/supabase/service'

type ServiceClient = ReturnType<typeof createServiceClient>

/** ADR-024: the Monday Business Preview series that `/bp` opens. */
export const BP_SERIES = 'monday'
/** Capacity when the series was linked without one; ticket_admit enforces the real one. */
export const BP_CAPACITY = 100
/** "Filling up" from this many registrations; no count is ever shown. */
export const BP_FILLING_FROM = 30

export type BpSession = { id: string; title: string; start_time: string; end_time: string; online_capacity: number | null }
export type BpFill = 'open' | 'filling' | 'full'

type Row = BpSession & { cancelled_at: string | null; tickets_cancelled_at: string | null }

/** The current session until it ends, then the next one; a cancelled one is skipped. */
export function pickBpSession(rows: Row[], now: number): BpSession | null {
  const live = rows
    .filter((r) => r.cancelled_at === null && r.tickets_cancelled_at === null && Date.parse(r.end_time) > now)
    .sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time))
  if (live.length === 0) return null
  const { id, title, start_time, end_time, online_capacity } = live[0]
  return { id, title, start_time, end_time, online_capacity }
}

export async function resolveBpSession(supabase: ServiceClient, seriesKey: string, now = Date.now()): Promise<BpSession | null> {
  const { data, error } = await supabase
    .from('calendar_events')
    .select('id, title, start_time, end_time, online_capacity, cancelled_at, tickets_cancelled_at')
    .eq('series_key', seriesKey)
    .gt('end_time', new Date(now).toISOString())
    .order('start_time', { ascending: true })
    .limit(10)
  if (error) throw error
  return pickBpSession(data, now)
}

export function bpFill(taken: number, capacity: number | null): BpFill {
  if (taken >= (capacity ?? BP_CAPACITY)) return 'full'
  return taken >= BP_FILLING_FROM ? 'filling' : 'open'
}

/** Online places that count against the capacity, as ticket_admit counts them. */
export async function bpTaken(supabase: ServiceClient, eventId: string): Promise<number> {
  const { count, error } = await supabase
    .from('ticket_admissions')
    .select('id', { count: 'exact', head: true })
    .eq('event_id', eventId)
    .eq('mode', 'online')
    .in('status', ['pending_zoom', 'active'])
    .neq('admitted_via', 'role')
  if (error) throw error
  return count ?? 0
}

/**
 * The series `/bp` opens. Browser tests run their own series, so parallel runs
 * against the shared DEV database never meet: `?series=e2e-…` is honoured only
 * when the E2E dev server sets BP_SERIES_PARAM (e2e/fakes/env.ts).
 */
export function bpSeriesKey(param: string | null | undefined): string {
  return process.env.BP_SERIES_PARAM === '1' && typeof param === 'string' && /^e2e-[a-z0-9-]{1,40}$/.test(param) ? param : BP_SERIES
}
