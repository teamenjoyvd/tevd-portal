import { auth } from '@clerk/nextjs/server'
import { createServiceClient } from '@/lib/supabase/service'
import { resendCopy } from '@/lib/email/send'
import { requireAdmin } from '@/lib/supabase/guards'

export async function GET(req: Request) {
  const { userId } = await auth()
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  const supabase = createServiceClient()
  const guard = await requireAdmin(userId, supabase)
  if (guard) return guard

  const { searchParams } = new URL(req.url)
  const page = Math.max(0, Number(searchParams.get('page') ?? '0'))
  const pageSize = Math.min(100, Math.max(1, Number(searchParams.get('pageSize') ?? '20')))
  const status = searchParams.get('status')
  const template = searchParams.get('template')

  const from = page * pageSize
  const to = from + pageSize - 1

  let query = supabase
    .from('notification_delivery_log')
    .select('id, template, recipient, status, error, resend_id, created_at, payload, queue_id, delivered_at, bounced_at', { count: 'exact' })
    .eq('channel', 'email')
    .order('created_at', { ascending: false })
    .range(from, to)

  // 2612-DEV-960: bounced is a delivery outcome from the Resend webhook, not a send status.
  if (status === 'bounced') query = query.not('bounced_at', 'is', null)
  else if (status && status !== 'all') query = query.eq('status', status)
  if (template && template !== 'all') query = query.eq('template', template)

  const [{ data, count, error }, tracking] = await Promise.all([query, supabase.rpc('email_tracking_ok')])

  if (error) return Response.json({ error: error.message }, { status: 500 })

  // The kept copy stays on the server; the page only needs to know Retry will work.
  const rows = (data ?? []).map(({ payload, ...row }) => ({
    ...row,
    can_retry: row.status === 'failed' && (row.queue_id !== null || resendCopy(payload) !== null),
  }))

  return Response.json({ rows, total: count ?? 0, tracking_ok: tracking.error ? null : tracking.data !== false })
}
