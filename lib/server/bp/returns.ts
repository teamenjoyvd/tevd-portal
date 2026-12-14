import type { createServiceClient } from '@/lib/supabase/service'
import { returnInfo, type MondayPlace, type ReturnInfo } from '@/lib/bp-return'

type ServiceClient = ReturnType<typeof createServiceClient>

export type Returning = ReturnInfo & { owner: string | null }

const key = (email: string) => email.trim().toLowerCase()

/**
 * ADR-024 (2612-DEV-1029): for the people on one session of a series, which
 * time this is for each (keyed by lowercased email), the last session they
 * were in, and the member whose lead they are. Only people back for a second
 * time or more are returned. An event outside a series returns nothing.
 */
export async function seriesReturns(
  supabase: ServiceClient, event: { id: string; series_key: string | null }, emails: string[],
): Promise<Map<string, Returning>> {
  const out = new Map<string, Returning>()
  const wanted = [...new Set(emails.filter(Boolean).map(key))]
  if (event.series_key === null || wanted.length === 0) return out
  const [history, leads] = await Promise.all([
    supabase.rpc('series_place_history', { p_series: event.series_key, p_emails: wanted }),
    supabase.from('leads').select('email, owner:profiles!leads_owner_profile_id_fkey ( first_name, last_name )').in('email', wanted),
  ])
  if (history.error) throw history.error
  if (leads.error) throw leads.error
  const byEmail = new Map<string, MondayPlace[]>()
  for (const r of history.data ?? []) byEmail.set(r.email, [...(byEmail.get(r.email) ?? []), r])
  const owners = new Map((leads.data ?? []).map((l) => [l.email, l.owner ? `${l.owner.first_name ?? ''} ${l.owner.last_name ?? ''}`.trim() || null : null]))
  for (const [email, places] of byEmail) {
    const info = returnInfo(places, event.id)
    if (info !== null && info.nth > 1) out.set(email, { ...info, owner: owners.get(email) ?? null })
  }
  return out
}

/** Which time this admission is for its person in the event's series, when it is a return; else null. */
export async function admissionReturnNth(supabase: ServiceClient, admissionId: string): Promise<number | null> {
  const { data, error } = await supabase.from('ticket_admissions')
    .select('attendee_email, event:calendar_events!inner ( id, series_key )').eq('id', admissionId).maybeSingle()
  if (error) throw error
  if (data === null || data.attendee_email === null) return null
  const found = await seriesReturns(supabase, data.event, [data.attendee_email])
  return found.get(key(data.attendee_email))?.nth ?? null
}
