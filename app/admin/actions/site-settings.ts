'use server'

import { auth } from '@clerk/nextjs/server'
import { revalidatePath } from 'next/cache'
import { createServiceClient } from '@/lib/supabase/service'
import { SHOW_CANCELLED_KEY } from '@/lib/server/site-settings'

/** 2612-DEV-968: whether members and guests see cancelled events. Admins only. */
export async function setShowCancelledEvents(show: boolean): Promise<{ ok: boolean }> {
  const { userId } = await auth()
  if (!userId) return { ok: false }
  const sb = createServiceClient()
  const { data: profile, error: profileError } = await sb.from('profiles').select('role').eq('clerk_id', userId).maybeSingle()
  if (profileError || profile?.role !== 'admin') return { ok: false }
  const { error } = await sb.from('settings').upsert({ key: SHOW_CANCELLED_KEY, value: show ? 'true' : 'false' })
  if (error) {
    console.error('[settings] show cancelled', error.code)
    return { ok: false }
  }
  revalidatePath('/admin/settings')
  revalidatePath('/calendar')
  revalidatePath('/')
  return { ok: true }
}
