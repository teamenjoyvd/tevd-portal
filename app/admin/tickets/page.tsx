import { auth } from '@clerk/nextjs/server'
import { redirect } from 'next/navigation'
import { createServiceClient } from '@/lib/supabase/service'
import { loadCompTargets, type CompTargets } from '@/lib/server/tickets/comp-targets'
import { TicketsClient } from './components/TicketsClient'

export const dynamic = 'force-dynamic'

export default async function TicketsPage() {
  const { userId } = await auth()
  if (!userId) redirect('/sign-in')

  const supabase = createServiceClient()
  const { data: profile } = await supabase.from('profiles').select('role').eq('clerk_id', userId).single()
  if (!profile || profile.role !== 'admin') redirect('/')

  // What a free pass can be valid for, and the series names (2611-DEV-869).
  let targets: CompTargets = { events: [], series: [], seriesLabels: {} }
  let loadFailed = false
  try {
    targets = await loadCompTargets(supabase)
  } catch (err) {
    loadFailed = true
    console.error('[TicketsPage] comp targets', err instanceof Error ? err.name : 'error')
  }

  return (
    <div className="space-y-6 pb-16">
      <TicketsClient loadFailed={loadFailed} targets={targets} />
    </div>
  )
}
