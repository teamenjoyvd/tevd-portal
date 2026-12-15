import { cookies } from 'next/headers'
import { auth } from '@clerk/nextjs/server'
import type { createServiceClient } from '@/lib/supabase/service'
import { holdsDevice } from './device'

type ServiceClient = ReturnType<typeof createServiceClient>
/** `voided`: the ticket was refunded or withdrawn, so the place can no longer be used (2612-DEV-1051). */
export type JoinablePlace = { id: string; name: string; voided: boolean }

const PREFIX = 'tkt_'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const deviceCookieName = (admissionId: string) => `${PREFIX}${admissionId}`

const toPlace = (r: { id: string; attendee_name: string; ticket_passes: { status: string } }): JoinablePlace => ({
  id: r.id,
  name: r.attendee_name,
  voided: r.ticket_passes.status === 'void',
})

async function joinable(supabase: ServiceClient, eventId: string, ids: string[]) {
  const { data, error } = await supabase
    .from('ticket_admissions')
    .select('id, attendee_name, device_token_hash, ticket_passes!inner(status)')
    .in('id', ids)
    .eq('event_id', eventId)
    .eq('mode', 'online')
    .in('status', ['pending_zoom', 'active'])
    .order('created_at')
  if (error) throw error
  return data
}

/** The places this device has a cookie for, checked or not. */
async function deviceTokens(): Promise<Map<string, string>> {
  return new Map(
    (await cookies()).getAll()
      .filter((c) => c.name.startsWith(PREFIX) && UUID.test(c.name.slice(PREFIX.length)))
      .map((c) => [c.name.slice(PREFIX.length).toLowerCase(), c.value]),
  )
}

/** Places whose cookie on this device matches the stored hash. Any other cookie is ignored. */
export async function heldAdmissions(supabase: ServiceClient, eventId: string): Promise<JoinablePlace[]> {
  const tokens = await deviceTokens()
  if (tokens.size === 0) return []
  return (await joinable(supabase, eventId, [...tokens.keys()]))
    .filter((r) => holdsDevice(r.device_token_hash, tokens.get(r.id)))
    .map(toPlace)
}

/**
 * 2612-DEV-1053: a refund ends the place and clears its device, so the page finds
 * it by the cookie's or the link's id alone. It shows a name and nothing to
 * press, the same as opening the emailed link.
 */
export async function refundedPlaces(supabase: ServiceClient, eventId: string, linkedId: string | undefined): Promise<JoinablePlace[]> {
  const ids = [...(await deviceTokens()).keys(), ...(linkedId !== undefined && UUID.test(linkedId) ? [linkedId.toLowerCase()] : [])]
  if (ids.length === 0) return []
  const { data, error } = await supabase
    .from('ticket_admissions')
    .select('id, attendee_name, ticket_passes!inner(status)')
    .in('id', ids)
    .eq('event_id', eventId)
    .eq('status', 'revoked')
    .eq('ticket_passes.status', 'void')
    .order('created_at')
  if (error) throw error
  return data.map(toPlace)
}

/** Whether this device holds an online place taken with this ticket. */
export async function holdsPlaceOf(supabase: ServiceClient, eventId: string, passId: string): Promise<boolean> {
  const ids = (await heldAdmissions(supabase, eventId)).map((p) => p.id)
  if (ids.length === 0) return false
  const { count, error } = await supabase
    .from('ticket_admissions')
    .select('id', { count: 'exact', head: true })
    .in('id', ids)
    .eq('pass_id', passId)
  if (error) throw error
  return (count ?? 0) > 0
}

export async function findJoinable(supabase: ServiceClient, eventId: string, admissionId: string): Promise<JoinablePlace | null> {
  if (!UUID.test(admissionId)) return null
  const row = (await joinable(supabase, eventId, [admissionId]))[0]
  return row === undefined ? null : toPlace(row)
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
    .select('id, attendee_name, ticket_passes!inner(holder_profile_id, status)')
    .eq('event_id', eventId)
    .eq('ticket_passes.holder_profile_id', profile.id)
    .eq('mode', 'online')
    .in('status', ['pending_zoom', 'active'])
    .order('created_at')
  if (placeError) throw placeError
  return data.map(toPlace)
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
    .select('id, attendee_name, ticket_passes!inner(holder_profile_id, status)')
    .eq('event_id', eventId)
    .eq('ticket_passes.holder_profile_id', profile.id)
    .eq('mode', 'in_person')
    .in('admitted_via', ['registration', 'code', 'admin'])
    .is('checked_in_at', null)
    .in('status', ['pending_zoom', 'active'])
    .order('created_at')
  if (placeError) throw placeError
  return data.map(toPlace)
}
