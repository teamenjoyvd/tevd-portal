// ── app/api/events/[id]/registrations/route.ts ────────────────────────────
// GET — the people on an event and the stage each has reached, tiered by who
// is asking (2608-DEV-709, ADR-022).
//
// All tiering and every stage live in event_journey
// (20261130000500_2611_feat_896_event_journey.sql): admin sees everything,
// core its inclusive LOS subtree, member its own sign-up plus its own guests.
// The guard below only excludes guests; it never narrows rows itself, so the
// roster can never widen by a route edit alone.
//
// p_viewer is the caller's own profile.id resolved server-side from Clerk. It
// is never read from the request; that is what makes the DEFINER RPC safe.

import { NextRequest } from 'next/server'
import { withProfile } from '@/lib/supabase/with-profile'
import { legacyStatus, type JourneyRow } from '@/lib/journey'
import type { EventRegistration } from '@/app/(dashboard)/calendar/components/popup/types'

type ViewerProfile = {
  id: string
  role: string
}

function toRegistration(r: JourneyRow): EventRegistration {
  return {
    id: r.id,
    registrant: r.name,
    email: r.email,
    profile_id: r.profile_id,
    is_member: r.is_member,
    status: legacyStatus(r),
    source: r.source,
    pass_id: r.pass_id,
    mode: r.mode,
    stage: r.stage,
    exit: r.exit,
    share_link_id: r.share_link_id,
    email_sent_at: r.email_sent_at,
    email_delivered_at: r.email_delivered_at,
    email_bounced_at: r.email_bounced_at,
    join_clicked_at: r.join_clicked_at,
    left_at: r.left_at,
    participated_minutes: r.participated_minutes,
    participation_source: r.participation_source,
    attended_at: r.in_meeting_at,
    cancelled_at: r.cancelled_at,
    created_at: r.registered_at,
    sharer_name: r.sharer_name,
    join_interest_at: r.join_interest_at,
  }
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
  const { id } = await params

  const ctx = await withProfile<ViewerProfile>('id, role')
  if (ctx.response) return ctx.response
  const { supabase, profile } = ctx

  // PGRST116 = PostgREST's "no row for .single()" — a genuinely absent
  // profile. Any other error is a real DB/lookup failure and must not be
  // reported to the caller as a 404.
  if (ctx.error && ctx.error.code !== 'PGRST116') {
    return Response.json({ error: 'Profile lookup failed' }, { status: 500 })
  }
  if (!profile) return Response.json({ error: 'Profile not found' }, { status: 404 })
  if (profile.role === 'guest') {
    return Response.json({ error: 'Guests cannot view registrations' }, { status: 403 })
  }

  const { data, error } = await supabase.rpc('event_journey', {
    p_event_id: id,
    p_viewer: profile.id,
  })

  // error.message is Postgres' own text (function and column names, or
  // "invalid input syntax for type uuid"). Log it; return a generic string.
  if (error) {
    console.error('[events/registrations] RPC failed:', { eventId: id, code: error.code, message: error.message })
    return Response.json({ error: 'Failed to load registrations' }, { status: 500 })
  }

  return Response.json({ registrations: ((data ?? []) as unknown as JourneyRow[]).map(toRegistration) })
}
