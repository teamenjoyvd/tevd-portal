import { auth } from '@clerk/nextjs/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getCallerContext } from '@/lib/supabase/guards'
import { getAdminTodo } from '@/lib/server/admin-todo'

/** Admin Home and the menu's Home count (2612-DEV-1074). */
export async function GET() {
  const { userId } = await auth()
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const supabase = createServiceClient()
  const ctx = await getCallerContext(userId, supabase, 'admin')
  if (ctx.guard) return ctx.guard

  try {
    return Response.json(await getAdminTodo(supabase, ctx.profile.id))
  } catch (err) {
    console.error('[admin-todo]', err instanceof Error ? err.message : 'error')
    return Response.json({ error: 'Could not load the list' }, { status: 500 })
  }
}
