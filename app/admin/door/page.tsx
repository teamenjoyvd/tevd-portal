import { auth } from '@clerk/nextjs/server'
import { redirect } from 'next/navigation'
import { createServiceClient } from '@/lib/supabase/service'
import { getCallerContext } from '@/lib/supabase/guards'
import { todaysDoorEvents } from '@/lib/server/tickets/door'
import { ScannerClient } from './components/ScannerClient'

export const dynamic = 'force-dynamic'

/** Door check-in. Admin-only (2611-DEV-806): the admin layout gates it, and so does this page. */
export default async function DoorPage() {
  const { userId } = await auth()
  if (!userId) redirect('/sign-in')
  const supabase = createServiceClient()
  const ctx = await getCallerContext(userId, supabase, 'admin')
  if (ctx.guard) redirect('/')
  return <ScannerClient events={await todaysDoorEvents(supabase)} />
}
