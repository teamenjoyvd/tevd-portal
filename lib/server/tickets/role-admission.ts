import type { createServiceClient } from '@/lib/supabase/service'
import { createZoomPort } from '@/lib/server/zoom/port'
import { revokeAdmission } from './admin'

type ServiceClient = ReturnType<typeof createServiceClient>

/**
 * 2612-DEV-926: an approved role comes with a place (approve_event_role_request
 * admits the holder with admitted_via 'role'). Giving the role up, or an admin
 * revoking it, ends that place too. A place the holder registered for
 * themselves is left alone. Never throws: the role change has already happened.
 * Returns whether a place ended, so the email can say so (2612-DEV-1058).
 */
export async function revokeRoleAdmission(
  supabase: ServiceClient,
  params: { eventId: string; profileId: string; actorId: string | null },
): Promise<boolean> {
  let ended = false
  try {
    const { data, error } = await supabase
      .from('ticket_admissions')
      .select('id, ticket_passes!inner(holder_profile_id)')
      .eq('event_id', params.eventId)
      .eq('ticket_passes.holder_profile_id', params.profileId)
      .eq('admitted_via', 'role')
      .in('status', ['pending_zoom', 'active'])
    if (error) throw error
    for (const row of data) {
      await revokeAdmission({ supabase, zoom: createZoomPort(supabase), adminId: params.actorId }, row.id)
      ended = true
    }
  } catch (err) {
    console.error('[roles] role place not revoked', params.eventId, err instanceof Error ? err.name : 'error')
  }
  return ended
}
