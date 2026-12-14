import { auth } from '@clerk/nextjs/server'
import { redirect } from 'next/navigation'
import { createServiceClient } from '@/lib/supabase/service'
import { BpAdminClient } from './components/BpAdminClient'

export const dynamic = 'force-dynamic'

/** /admin/bp (ADR-024, 2612-DEV-1028): the /bp funnel, failures, leads and each person's timeline. Admins only. */
export default async function BpAdminPage() {
  const { userId } = await auth()
  if (!userId) redirect('/sign-in')
  const supabase = createServiceClient()
  const { data: profile } = await supabase.from('profiles').select('role').eq('clerk_id', userId).single()
  if (!profile || profile.role !== 'admin') redirect('/')
  return (
    <div className="space-y-6 pb-16">
      <BpAdminClient />
    </div>
  )
}
