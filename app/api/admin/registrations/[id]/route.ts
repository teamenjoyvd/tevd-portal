import { auth } from '@clerk/nextjs/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getCallerContext } from '@/lib/supabase/guards'
import { sendNotificationEmail } from '@/lib/email/send'
import { renderEmailTemplate } from '@/lib/email/templates/render'
import { TripRegistrationEmail } from '@/lib/email/templates/TripRegistrationEmail'
import { resolveProfileEmail } from '@/lib/server/profile-email'

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const { userId } = await auth()
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  const supabase = createServiceClient()
  const ctx = await getCallerContext(userId, supabase, 'admin')
  if (ctx.guard) return ctx.guard

  const { status } = await req.json()
  if (!['approved', 'denied'].includes(status)) {
    return Response.json({ error: 'Invalid status' }, { status: 400 })
  }

  const { data, error } = await supabase
    .from('trip_registrations')
    .update({ status })
    .eq('id', id)
    .select('*, profile:profiles!profile_id(id, first_name, contact_email, clerk_id), trip:trips(id, title, destination, start_date, end_date)')
    .single()

  if (error) return Response.json({ error: error.message }, { status: 500 })

  // Trigger email asynchronously
  const regProfile = data.profile as { id: string; first_name: string | null; contact_email: string | null; clerk_id: string | null } | null
  const regTrip = data.trip as { id: string; title: string; destination: string | null; start_date: string | null; end_date: string | null }
  // Fire-and-forget; the address falls back to Clerk (2612-DEV-1004).
  void (async () => {
    const to = await resolveProfileEmail(regProfile)
    if (to === null) return
    const html = await renderEmailTemplate(
      TripRegistrationEmail({
        firstName: regProfile?.first_name || 'Member',
        tripTitle: regTrip.title,
        destination: regTrip.destination ?? '',
        startDate: regTrip.start_date ?? '',
        endDate: regTrip.end_date ?? '',
        status: status as 'approved' | 'denied',
      })
    )
    await sendNotificationEmail({
      to,
      subject: `Trip Registration ${status === 'approved' ? 'Approved ✓' : 'Declined'}`,
      html,
      template: 'trip_registration_status',
      meta: { registration_id: data.id, trip_id: data.trip_id, profile_id: data.profile_id },
      recipientProfileId: data.profile_id,
    })
  })().catch(console.error)

  return Response.json(data)
}
