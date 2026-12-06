import { auth } from '@clerk/nextjs/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getCallerContext } from '@/lib/supabase/guards'
import { resolveProfileEmail } from '@/lib/server/profile-email'

/** Shape returned by the `.select()` join on the PATCH query. */
interface PaymentWithJoins {
  id: string
  amount: number
  currency: string
  transaction_date: string
  admin_status: string
  admin_note: string | null
  profile_id: string
  profile: { first_name: string; contact_email: string | null; clerk_id: string | null } | null
  trips: { title: string } | null
  payable_items: { title: string } | null
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { userId } = await auth()
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  const supabase = createServiceClient()
  const ctx = await getCallerContext(userId, supabase, 'adminOrCore')
  if (ctx.guard) return ctx.guard

  const { id } = await params
  const body = await req.json()
  const { admin_status, admin_note } = body

  if (!admin_status || !['approved', 'rejected'].includes(admin_status)) {
    return Response.json({ error: 'admin_status must be approved or rejected' }, { status: 400 })
  }

  // 2607-DEV-676: a row belonging to an on-behalf group is approved or rejected
  // only as a whole group, via /api/admin/payments/group/[groupId]. Refusing here
  // makes partial approval structurally impossible rather than merely discouraged
  // — half a group approved would put real money on one ledger and not the other.
  const { data: existing } = await supabase
    .from('payments')
    .select('payment_group_id')
    .eq('id', id)
    .single()

  if (existing?.payment_group_id) {
    return Response.json(
      { error: 'This payment is part of a group — approve or reject the whole group', payment_group_id: existing.payment_group_id },
      { status: 409 },
    )
  }

  const { data, error } = await supabase
    .from('payments')
    .update({ admin_status, admin_note: admin_note ?? null })
    .eq('id', id)
    .select('*, profile:profiles!profile_id(first_name, contact_email, clerk_id), trips(title), payable_items(title)')
    .single()

  if (error) return Response.json({ error: error.message }, { status: 500 })

  // Cast to the typed interface — Supabase cannot infer aliased join shapes
  const typed = data as unknown as PaymentWithJoins

  // Trigger email asynchronously
  const itemTitle = typed.trips?.title || typed.payable_items?.title || 'Unknown Item'
  const emailStatus = admin_status === 'rejected' ? 'denied' : 'approved'

  // Fire-and-forget; the address falls back to Clerk (2612-DEV-1004).
  const profile = typed.profile
  if (profile) {
    void (async () => {
      const to = await resolveProfileEmail(profile)
      if (to === null) return
      const [{ sendNotificationEmail }, { renderEmailTemplate }, { PaymentStatusEmail }] = await Promise.all([
        import('@/lib/email/send'),
        import('@/lib/email/templates/render'),
        import('@/lib/email/templates/PaymentStatusEmail'),
      ])
      const html = await renderEmailTemplate(
        PaymentStatusEmail({
          firstName: profile.first_name || 'Member',
          amount: typed.amount,
          currency: typed.currency,
          transactionDate: typed.transaction_date,
          adminStatus: emailStatus,
          itemTitle,
          adminNote: admin_note,
        })
      )
      await sendNotificationEmail({
        to,
        subject: `Payment ${emailStatus === 'approved' ? 'Approved ✓' : 'Declined'}`,
        html,
        template: 'payment_status',
        meta: { payment_id: typed.id, profile_id: typed.profile_id },
        recipientProfileId: typed.profile_id,
      })
    })().catch(console.error)
  }

  return Response.json(data)
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
  const { userId } = await auth()
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  const supabase = createServiceClient()
  const ctx = await getCallerContext(userId, supabase, 'adminOrCore')
  if (ctx.guard) return ctx.guard

  const { id } = await params

  // Same whole-group rule as PATCH: deleting one row would leave the rest of the
  // group orphaned and the payer's total silently short.
  const { data: existing } = await supabase
    .from('payments')
    .select('payment_group_id')
    .eq('id', id)
    .single()

  if (existing?.payment_group_id) {
    return Response.json(
      { error: 'This payment is part of a group — delete the whole group', payment_group_id: existing.payment_group_id },
      { status: 409 },
    )
  }

  const { error } = await supabase.from('payments').delete().eq('id', id)
  if (error) return Response.json({ error: error.message }, { status: 500 })

  return new Response(null, { status: 204 })
}
