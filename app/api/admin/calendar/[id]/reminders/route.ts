import { auth } from '@clerk/nextjs/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getCallerContext } from '@/lib/supabase/guards'
import { REMINDER_COLUMNS, withRecipient } from '@/lib/reminders'

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const { userId } = await auth()
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const supabase = createServiceClient()
  const ctx = await getCallerContext(userId, supabase, 'admin')
  if (ctx.guard) return ctx.guard

  const { data, error } = await supabase
    .from('notification_queue')
    .select(REMINDER_COLUMNS)
    .eq('event_id', id)
    .order('send_at', { ascending: true })

  if (error) return Response.json({ error: error.message }, { status: 500 })
  return Response.json((data ?? []).map(withRecipient))
}
