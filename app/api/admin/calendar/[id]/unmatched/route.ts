import { auth } from '@clerk/nextjs/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getCallerContext } from '@/lib/supabase/guards'

export type UnmatchedRow = {
  id: string
  name: string
  email: string | null
  minutes: number
  status: 'new' | 'attached' | 'walk_in' | 'ignored'
  admission_id: string | null
}

/**
 * People Zoom's report lists for this event whom no admission matched
 * (2612-DEV-936). Open ones first, then the most minutes.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const { userId } = await auth()
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const supabase = createServiceClient()
  const ctx = await getCallerContext(userId, supabase, 'admin')
  if (ctx.guard) return ctx.guard

  const { data, error } = await supabase
    .from('zoom_unmatched_participants')
    .select('id, name, email, minutes, status, admission_id')
    .eq('event_id', id)
    .order('minutes', { ascending: false })
  if (error) return Response.json({ error: 'Could not load' }, { status: 500 })
  const rows = (data ?? []) as UnmatchedRow[]
  rows.sort((a, b) => Number(a.status !== 'new') - Number(b.status !== 'new'))
  return Response.json({ rows })
}
