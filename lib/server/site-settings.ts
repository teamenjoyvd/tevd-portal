// Server-only — never import from client components.
import type { createServiceClient } from '@/lib/supabase/service'

type ServiceClient = ReturnType<typeof createServiceClient>

/** 2612-DEV-968: members and guests see cancelled events (struck through) unless an admin turns this off. */
export const SHOW_CANCELLED_KEY = 'show_cancelled_events'

/** On unless the row says 'false' (the settings table stores 'true'/'false' strings, like the reminder toggles). */
export async function showCancelledEvents(supabase: ServiceClient): Promise<boolean> {
  const { data, error } = await supabase.from('settings').select('value').eq('key', SHOW_CANCELLED_KEY).maybeSingle()
  if (error) throw error
  return data?.value !== 'false'
}

/**
 * Whether a cancelled event is left out for this viewer. Admins always see it.
 * Callers pass the event's cancelled_at and the viewer's role ('guest' when signed out).
 */
export function hidesCancelled(cancelledAt: string | null, role: string, showCancelled: boolean): boolean {
  return cancelledAt !== null && role !== 'admin' && !showCancelled
}
