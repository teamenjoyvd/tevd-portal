// ── app/api/profile/event-shares/route.ts ────────────────────────────────
// POST  — upsert share link for the authenticated member
// GET   — return all share links with nested guest data, supports filtering

import { requireAuth, withProfile } from '@/lib/supabase/with-profile'
import { fetchEventShares } from '@/lib/server/event-shares'
import { randomBytes } from 'crypto'
import { z } from 'zod'
import { NextRequest } from 'next/server'
import { getLangFromCookies } from '@/lib/utils/lang-cookie'
import { isShareable } from '@/lib/events/shareable'
import { getTicketFlow } from '@/lib/server/tickets/flow'

// ── POST ─────────────────────────────────────────────────────────────────

const postSchema = z.object({
  event_id:     z.string().uuid(),
  share_method: z.enum(['native', 'clipboard', 'qr']),
})

export async function POST(req: NextRequest): Promise<Response> {
  const authCtx = await requireAuth()
  if (authCtx.response) return authCtx.response

  const body = await req.json().catch(() => null)
  const parsed = postSchema.safeParse(body)
  if (!parsed.success) return Response.json({ error: 'Invalid request' }, { status: 400 })

  const { event_id, share_method } = parsed.data

  const ctx = await withProfile()
  if (ctx.response) return ctx.response
  const { supabase, profile } = ctx

  if (!profile) return Response.json({ error: 'Profile not found' }, { status: 404 })
  if (profile.role === 'guest') return Response.json({ error: 'Guests cannot share events' }, { status: 403 })

  // Sharer's language preference — profiles has no lang column, so capture the
  // tevd_lang cookie at write time and store it on the share link row.
  const lang = await getLangFromCookies()

  // Verify the event exists and is open to people without an account
  const { data: event } = await supabase
    .from('calendar_events')
    .select('id, allow_guest_registration, cancelled_at')
    .eq('id', event_id)
    .single()

  // The flag alone settles most events; only a flag-off one needs its products.
  const ticketKind = event && !event.allow_guest_registration
    ? (await getTicketFlow(supabase, event_id))?.kind ?? null
    : null
  if (!event || !isShareable({ allow_guest_registration: event.allow_guest_registration, ticketKind })) {
    return Response.json({ error: 'Event does not allow guest registration' }, { status: 400 })
  }
  // 2611-DEV-824: nothing to invite anyone to (#821).
  if (event.cancelled_at) {
    return Response.json({ error: 'Event has been cancelled', code: 'event_cancelled' }, { status: 409 })
  }

  // Check if an ACTIVE (non-revoked) link already exists for this member+event
  // pair. If it does, return the existing token — never regenerate it, as the
  // member may have already distributed it. Revoked links are historical rows
  // now (partial unique index scopes uniqueness to revoked_at IS NULL), so
  // there can be at most one match here.
  const { data: existing } = await supabase
    .from('event_share_links')
    .select('token')
    .eq('profile_id', profile.id)
    .eq('event_id', event_id)
    .is('revoked_at', null)
    .maybeSingle()

  if (existing) {
    // Update share_method (last-write-wins) without touching the token. Refresh
    // lang too — the sharer may have switched languages since the link was minted.
    await supabase
      .from('event_share_links')
      .update({ share_method, lang })
      .eq('profile_id', profile.id)
      .eq('event_id', event_id)
      .is('revoked_at', null)

    return Response.json({ token: existing.token })
  }

  // No active link — mint a fresh url-safe token (16 bytes = 22 base64url
  // chars) as a NEW row. Any prior revoked link for this (profile, event)
  // pair is left untouched so its token keeps resolving to "revoked" and its
  // already-registered guests keep their 'cancelled' status.
  const token = randomBytes(16).toString('base64url')

  const { data: link, error } = await supabase
    .from('event_share_links')
    .insert({ profile_id: profile.id, event_id, token, share_method, lang })
    .select('token')
    .single()

  if (error || !link) return Response.json({ error: 'Failed to create share link' }, { status: 500 })

  return Response.json({ token: link.token })
}

// ── GET ───────────────────────────────────────────────────────────────────

export async function GET(req: NextRequest): Promise<Response> {
  const ctx = await withProfile()
  if (ctx.response) return ctx.response
  const { supabase, profile } = ctx

  if (!profile) return Response.json({ error: 'Profile not found' }, { status: 404 })

  const { searchParams } = req.nextUrl
  const eventId  = searchParams.get('event_id')
  const status   = searchParams.get('status')   // 'pending' | 'confirmed' | 'attended'
  const method   = searchParams.get('method')   // 'native' | 'clipboard'
  const from     = searchParams.get('from')     // ISO date
  const to       = searchParams.get('to')       // ISO date
  const q        = searchParams.get('q')        // guest name search

  const { data: result, error } = await fetchEventShares(supabase, profile.id, {
    eventId, status, method, from, to, q,
  })

  if (error) return Response.json({ error: error.message }, { status: 500 })

  return Response.json({ links: result, total: (result ?? []).length })
}
