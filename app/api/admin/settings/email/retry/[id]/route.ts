import { auth } from '@clerk/nextjs/server'
import { createServiceClient } from '@/lib/supabase/service'
import { requireAdmin } from '@/lib/supabase/guards'
import { getEmailConfig, resendCopy, sendTransactionalEmail } from '@/lib/email/send'
import type { Json } from '@/types/supabase'

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { userId } = await auth()
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  const supabase = createServiceClient()
  const guard = await requireAdmin(userId, supabase)
  if (guard) return guard

  const { id } = await params

  // 1. Fetch the failed log row
  const { data: log, error: fetchErr } = await supabase
    .from('notification_delivery_log')
    .select('*')
    .eq('id', id)
    .single()

  if (fetchErr || !log) return Response.json({ error: 'Log entry not found' }, { status: 404 })
  if (log.status === 'sent') return Response.json({ error: 'Email already sent' }, { status: 400 })

  if (log.queue_id) {
    const { error: queueErr } = await supabase
      .from('notification_queue')
      .update({
        status: 'pending',
        attempts: 0,
        send_at: new Date().toISOString(),
        sent_at: null,
        last_error: null,
      })
      .eq('id', log.queue_id)
    if (queueErr) {
      return Response.json({ error: queueErr.message }, { status: 500 })
    }
    return Response.json({ success: true })
  }

  // 2. Send the same email again. The failed row keeps its subject and HTML
  //    (2612-DEV-1058); rows from before that, and codes or tickets, do not.
  const copy = resendCopy(log.payload)
  if (copy === null) return Response.json({ error: 'This email cannot be sent again from here' }, { status: 409 })
  if ((await getEmailConfig()).enabled !== true) return Response.json({ error: 'Emails are switched off' }, { status: 409 })

  const meta = { ...(log.payload as Record<string, unknown>) }
  delete meta.resend
  const result = await sendTransactionalEmail({ to: log.recipient, ...copy, template: log.template, meta })
  if (!result.sent) return Response.json({ error: result.error }, { status: 502 })

  // The copy has done its job: drop it, which also removes the Retry button.
  const { error: clearErr } = await supabase.from('notification_delivery_log').update({ payload: meta as Json }).eq('id', id)
  if (clearErr) console.error('[email] resent, but the copy was not cleared', id, clearErr.code)
  return Response.json({ success: true })
}
