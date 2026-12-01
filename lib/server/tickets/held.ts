import { cookies } from 'next/headers'
import { auth } from '@clerk/nextjs/server'
import type { createServiceClient } from '@/lib/supabase/service'
import { holdsDevice } from './device'

type ServiceClient = ReturnType<typeof createServiceClient>
export type JoinablePlace = { id: string; name: string }

const PREFIX = 'tkt_'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const deviceCookieName = (admissionId: string) => `${PREFIX}${admissionId}`

async function joinable(supabase: ServiceClient, eventId: string, ids: string[]) {
  const { data, error } = await supabase
    .from('ticket_admissions')
    .select('id, attendee_name, device_token_hash')
    .in('id', ids)
    .eq('event_id', eventId)
    .eq('mode', 'online')
    .in('status', ['pending_zoom', 'active'])
    .order('created_at')
  if (error) throw error
  return data
}

/** Places whose cookie on this device matches the stored hash. Any other cookie is ignored. */
export async function heldAdmissions(supabase: ServiceClient, eventId: string): Promise<JoinablePlace[]> {
  const tokens = new Map(
    (await cookies()).getAll()
      .filter((c) => c.name.startsWith(PREFIX) && UUID.test(c.name.slice(PREFIX.length)))
      .map((c) => [c.name.slice(PREFIX.length).toLowerCase(), c.value]),
  )
  if (tokens.size === 0) return []
  return (await joinable(supabase, eventId, [...tokens.keys()]))
    .filter((r) => holdsDevice(r.device_token_hash, tokens.get(r.id)))
    .map((r) => ({ id: r.id, name: r.attendee_name }))
}

export async function findJoinable(supabase: ServiceClient, eventId: string, admissionId: string): Promise<JoinablePlace | null> {
  if (!UUID.test(admissionId)) return null
  const row = (await joinable(supabase, eventId, [admissionId]))[0]
  return row === undefined ? null : { id: row.id, name: row.attendee_name }
}

/**
 * 2612-DEV-926: a signed-in member's own online places for the event, on any
 * device. Pressing Join still claims the device, or asks for a one-time code
 * when another device holds the place.
 */
export async function memberPlaces(supabase: ServiceClient, eventId: string): Promise<JoinablePlace[]> {
  const { userId } = await auth()
  if (!userId) return []
  const { data: profile, error } = await supabase.from('profiles').select('id').eq('clerk_id', userId).maybeSingle()
  if (error) throw error
  if (profile === null) return []
  const { data, error: placeError } = await supabase
    .from('ticket_admissions')
    .select('id, attendee_name, ticket_passes!inner(holder_profile_id)')
    .eq('event_id', eventId)
    .eq('ticket_passes.holder_profile_id', profile.id)
    .eq('mode', 'online')
    .in('status', ['pending_zoom', 'active'])
    .order('created_at')
  if (placeError) throw placeError
  return data.map((r) => ({ id: r.id, name: r.attendee_name }))
}

/**
 * 2612-DEV-958: a signed-in member's own in-person places for the event, so
 * they can move one online. Same ownership rule as memberPlaces.
 */
export async function memberInPersonPlaces(supabase: ServiceClient, eventId: string): Promise<JoinablePlace[]> {
  const { userId } = await auth()
  if (!userId) return []
  const { data: profile, error } = await supabase.from('profiles').select('id').eq('clerk_id', userId).maybeSingle()
  if (error) throw error
  if (profile === null) return []
  const { data, error: placeError } = await supabase
    .from('ticket_admissions')
    .select('id, attendee_name, ticket_passes!inner(holder_profile_id)')
    .eq('event_id', eventId)
    .eq('ticket_passes.holder_profile_id', profile.id)
    .eq('mode', 'in_person')
    .in('admitted_via', ['registration', 'code', 'admin'])
    .is('checked_in_at', null)
    .in('status', ['pending_zoom', 'active'])
    .order('created_at')
  if (placeError) throw placeError
  return data.map((r) => ({ id: r.id, name: r.attendee_name }))
}
