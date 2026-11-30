import type { createServiceClient } from '@/lib/supabase/service'
import { formatDateMediumEn, formatTime } from '@/lib/format'

const ROLE_NAME: Record<string, string> = { HOST: 'Host', SPEAKER: 'Speaker', PRODUCTS: 'Products' }

/**
 * [2611-DEV-877] In-app notice to every admin (but the one who acted) that a
 * member gave up an approved role, so the reopened slot doesn't sit empty
 * unnoticed. Same channel and type as the new-request notice
 * (`notify_role_request`). Never throws: the cancel already happened, and an
 * alert must not undo the work it reports.
 */
export async function alertAdminsRoleGivenUp(
  supabase: ReturnType<typeof createServiceClient>,
  { eventId, profileId, roleLabel }: { eventId: string; profileId: string; roleLabel: string },
): Promise<void> {
  try {
    const { data: event } = await supabase.from('calendar_events').select('title, start_time').eq('id', eventId).maybeSingle()
    const { data: member } = await supabase.from('profiles').select('first_name, last_name').eq('id', profileId).maybeSingle()
    const { data: admins, error } = await supabase.from('profiles').select('id').eq('role', 'admin')
    if (error) throw error
    const recipients = (admins ?? []).filter((a) => a.id !== profileId)
    if (recipients.length === 0) return

    const name = `${member?.first_name ?? ''} ${member?.last_name ?? ''}`.trim() || 'A member'
    const role = ROLE_NAME[roleLabel] ?? roleLabel
    const when = event?.start_time ? ` on ${formatDateMediumEn(event.start_time)} at ${formatTime(event.start_time)}` : ''
    const message = `${name} gave up ${role} for ${event?.title ?? 'an event'}${when}. The slot is open again.`

    const { error: insertError } = await supabase.from('member_notifications').insert(
      recipients.map((a) => ({
        profile_id: a.id,
        type: 'role_request' as const,
        title: 'Role given up',
        message,
        action_url: '/roles',
      })),
    )
    if (insertError) throw insertError
  } catch (err) {
    console.error('[request-role] admin give-up alert failed:', err)
  }
}
