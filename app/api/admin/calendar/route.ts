import { auth } from '@clerk/nextjs/server'
import { createServiceClient } from '@/lib/supabase/service'
import { requireAdmin, getCallerContext } from '@/lib/supabase/guards'
import type { Database } from '@/types/supabase'
import { listEventRecipients } from '@/lib/notifications/guest-event-changes'

type CategoryFilter = 'N21' | 'Personal'

function parseCategory(value: string | null): CategoryFilter | null {
  return value === 'N21' || value === 'Personal' ? value : null
}

// Escape LIKE/ILIKE wildcards so a literal `%` or `_` in the search term
// doesn't get treated as a SQL wildcard.
function escapeLike(value: string): string {
  return value.replace(/([%_\\])/g, '\\$1')
}

export async function GET(req: Request): Promise<Response> {
  const { userId } = await auth()
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const supabase = createServiceClient()
  const guard = await requireAdmin(userId, supabase)
  if (guard) return guard

  const { searchParams } = new URL(req.url)
  const search = searchParams.get('search')
  const category = parseCategory(searchParams.get('category'))
  const timeScope = searchParams.get('timeScope') ?? 'upcoming' // 'upcoming' | 'past' | 'all'

  let query = supabase
    .from('calendar_events')
    .select('*')
    .order('start_time', { ascending: true })

  if (search) query = query.ilike('title', `%${escapeLike(search)}%`)
  if (category) query = query.eq('category', category)

  const now = new Date().toISOString()
  if (timeScope === 'upcoming') query = query.gte('start_time', now)
  else if (timeScope === 'past') query = query.lt('start_time', now)

  const { data, error } = await query
  if (error) return Response.json({ error: error.message }, { status: 500 })

  // guest_registration_count per event drives the "N registered guests will be
  // notified" confirm-dialog copy in AdminCalendarClient. It is the length of
  // the very list the event-change and cancellation emails go to (2612-DEV-928):
  // guests holding a live ticket admission, with an address. Members
  // are not mailed there (2608-DEV-707), so they are not counted.
  const countByEventId = new Map<string, number>()
  // Only these are mailed when nothing but the meeting link changed (2612-DEV-1063).
  const onlineByEventId = new Map<string, number>()
  try {
    const recipients = await listEventRecipients(supabase, (data ?? []).map(ev => ev.id))
    for (const [eventId, list] of recipients) {
      countByEventId.set(eventId, list.length)
      onlineByEventId.set(eventId, list.filter(r => r.mode === 'online').length)
    }
  } catch (err) {
    console.error('Failed to count event recipients, defaulting to 0:', err)
  }
  // 2612-DEV-990: the row shows what a ticket costs (free places are not a price).
  const priceByEventId = new Map<string, number>()
  if ((data ?? []).length > 0) {
    const { data: products, error: productError } = await supabase
      .from('ticket_products')
      .select('event_id, price_cents')
      .in('event_id', (data ?? []).map(ev => ev.id))
      .gt('price_cents', 0)
    if (productError) console.error('Failed to read ticket prices:', productError.code)
    for (const p of products ?? []) {
      if (p.event_id === null) continue
      const known = priceByEventId.get(p.event_id)
      if (known === undefined || p.price_cents < known) priceByEventId.set(p.event_id, p.price_cents)
    }
  }
  const withCounts = (data ?? []).map(ev => ({
    ...ev,
    guest_registration_count: countByEventId.get(ev.id) ?? 0,
    guest_online_count: onlineByEventId.get(ev.id) ?? 0,
    ticket_price_cents: priceByEventId.get(ev.id) ?? null,
  }))

  return Response.json(withCounts)
}

export async function POST(req: Request): Promise<Response> {
  const { userId } = await auth()
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const supabase = createServiceClient()
  const ctx = await getCallerContext(userId, supabase, 'admin')
  if (ctx.guard) return ctx.guard
  const caller = ctx.profile

  const body = await req.json().catch(() => null)
  if (body === null || body === undefined || typeof body !== 'object' || Array.isArray(body)) {
    return Response.json({ error: 'Invalid or empty request body' }, { status: 400 })
  }

  const allowed = [
    'title', 'description', 'start_time', 'end_time', 'category',
    'event_type', 'meeting_url', 'location', 'access_roles', 'available_roles',
    'allow_guest_registration', 'in_person_capacity', 'week_number',
  ] as const
  const picked: Record<string, unknown> = {}
  for (const key of allowed) {
    if (key in body) picked[key] = (body as Record<string, unknown>)[key]
  }

  if (typeof picked.title !== 'string' || typeof picked.start_time !== 'string' || typeof picked.end_time !== 'string') {
    return Response.json({ error: 'title, start_time, and end_time are required' }, { status: 400 })
  }

  const startDate = new Date(picked.start_time)
  const endDate = new Date(picked.end_time)
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
    return Response.json({ error: 'start_time and end_time must be valid dates' }, { status: 400 })
  }

  // Auto-compute week_number only when the field is genuinely absent (not merely falsy — 0 is a valid value)
  if (picked.week_number === null || picked.week_number === undefined) {
    const startOfYear = new Date(startDate.getFullYear(), 0, 1)
    picked.week_number = Math.ceil(((startDate.getTime() - startOfYear.getTime()) / 86400000 + startOfYear.getDay() + 1) / 7)
  }
  if (typeof picked.week_number !== 'number' || !Number.isInteger(picked.week_number)) {
    return Response.json({ error: 'week_number must be an integer' }, { status: 400 })
  }

  const insertData: Database['public']['Tables']['calendar_events']['Insert'] = {
    ...picked,
    title: picked.title,
    start_time: picked.start_time,
    end_time: picked.end_time,
    week_number: picked.week_number,
    created_by: caller.id,
    // 2608-DEV-764: the Google sync only reconciles (and only deletes) rows it
    // owns, i.e. source = 'google'. An event created here is the portal's, so
    // the next sync run must leave it alone. `source` is deliberately absent
    // from `allowed` above — a client cannot claim another source.
    source: 'portal',
  }

  const { data, error } = await supabase.from('calendar_events').insert(insertData).select().single()
  if (error) return Response.json({ error: error.message }, { status: 500 })

  // Seed role slots for the new event
  const roles: string[] = data.available_roles ?? []
  if (roles.length > 0) {
    const { error: upsertError } = await supabase.from('event_role_slots').upsert(
      roles.map(role_label => ({ event_id: data.id, role_label })),
      { onConflict: 'event_id,role_label', ignoreDuplicates: true }
    )
    if (upsertError) return Response.json({ error: upsertError.message }, { status: 500 })
  }

  return Response.json(data, { status: 201 })
}
