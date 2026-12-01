import type { createServiceClient } from '@/lib/supabase/service'
import { discoverOne, forgetWebinar } from './discovery'
import { alertAdmins, linkedConfig, reimport } from './sessions'

type ServiceClient = ReturnType<typeof createServiceClient>

export type WebinarChange = 'created' | 'updated' | 'deleted'
export type WebinarOutcome = 'reimported' | 'alerted' | 'discovered' | 'forgotten'

/**
 * 2612-DEV-972 (ADR-023): Zoom told us a webinar was created, changed or
 * deleted. A linked one is re-read at once, so a new title or time shows
 * within seconds. One deleted in Zoom keeps its events (people may hold
 * places) and admins are told. One nobody linked updates its Needs attention
 * entry. Re-delivery is harmless: each step converges on Zoom's current state.
 */
export async function onWebinarChange(supabase: ServiceClient, webinarId: string, change: WebinarChange): Promise<WebinarOutcome> {
  const config = await linkedConfig(supabase, webinarId)
  if (config !== null) {
    if (change === 'deleted') {
      await alertAdmins(supabase, [`Webinar ${webinarId} was deleted in Zoom. Its events stay on the calendar: cancel them there if they will not happen.`])
      return 'alerted'
    }
    await alertAdmins(supabase, await reimport(supabase, config))
    return 'reimported'
  }
  if (change === 'deleted') {
    await forgetWebinar(supabase, webinarId)
    return 'forgotten'
  }
  await discoverOne(supabase, webinarId)
  return 'discovered'
}
