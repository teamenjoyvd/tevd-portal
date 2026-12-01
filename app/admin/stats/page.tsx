import { auth } from '@clerk/nextjs/server'
import { redirect } from 'next/navigation'
import { createServiceClient } from '@/lib/supabase/service'
import { StatsClient } from './components/StatsClient'

export const dynamic = 'force-dynamic'

/** /admin/stats (2612-DEV-940): attendance, no-shows, revenue and sharers. */
export default async function StatsPage() {
  const { userId } = await auth()
  if (!userId) redirect('/sign-in')
  const supabase = createServiceClient()
  const { data: profile } = await supabase.from('profiles').select('role').eq('clerk_id', userId).single()
  if (!profile || profile.role !== 'admin') redirect('/')
  return (
    <div className="space-y-6 pb-16">
      <StatsClient />
    </div>
  )
}
