import { auth } from '@clerk/nextjs/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getCallerContext } from '@/lib/supabase/guards'
import { csvHeaders, toCsv, type CsvCell } from '@/lib/csv'
import { formatCurrency, formatDateTime } from '@/lib/format'
import { countVisits, journeyFunnel, reached, type Exit, type Stage, type VisitRow } from '@/lib/journey'

/** One person on the event, as hub_export_rows returns them (2612-DEV-939). */
export type ExportRow = {
  id: string
  name: string
  email: string | null
  is_member: boolean
  mode: string | null
  admitted_via: string
  share_link_id: string | null
  sharer_name: string | null
  product_kind: string
  revenue_cents: number
  order_id: string | null
  order_total_cents: number | null
  refunded_cents: number | null
  refunded_at: string | null
  registered_at: string
  email_delivered_at: string | null
  email_bounced_at: string | null
  join_clicked_at: string | null
  in_meeting_at: string | null
  participated_minutes: number | null
  participation_source: string | null
  stage: Stage
  exit: Exit | null
  checked_in_at: string | null
  cancelled_at: string | null
  cancelled_by_name: string | null
}

export const SHEETS = ['people', 'unmatched', 'sharers'] as const
type Sheet = (typeof SHEETS)[number]

const at = (iso: string | null) => (iso ? formatDateTime(iso) : '')
const money = (cents: number | null) => (cents === null ? '' : formatCurrency(Number(cents) / 100))

function people(rows: ExportRow[]): [string[], CsvCell[][]] {
  const header = ['Name', 'Email', 'Guest or member', 'Mode', 'Admitted via', 'Link', 'Link of', 'Product',
    'Price earned', 'Order', 'Order total', 'Refunded', 'Refunded at', 'Registered', 'Email delivered',
    'Email bounced', 'Join pressed', 'First in the meeting', 'Minutes', 'Minutes from', 'Participated',
    'Checked in', 'Stage', 'Exit', 'Cancelled at', 'Cancelled by']
  return [header, rows.map((r) => [
    r.name, r.email, r.is_member ? 'member' : 'guest', r.mode, r.admitted_via, r.share_link_id, r.sharer_name,
    r.product_kind, money(r.revenue_cents), r.order_id, money(r.order_total_cents),
    r.refunded_cents ? money(r.refunded_cents) : '', at(r.refunded_at), at(r.registered_at),
    at(r.email_delivered_at), at(r.email_bounced_at), at(r.join_clicked_at), at(r.in_meeting_at),
    r.participated_minutes, r.participation_source, r.stage === 'participated' ? 'yes' : 'no',
    at(r.checked_in_at), r.stage, r.exit, at(r.cancelled_at),
    r.cancelled_at ? (r.cancelled_by_name ?? 'the attendee') : '',
  ])]
}

/**
 * GET ?sheet=people|unmatched|sharers — the admin event hub's CSV export
 * (plan section 8). Every file goes through lib/csv (BOM, `;`, formula guard);
 * the stages, revenue and funnel are the same ones every screen shows.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const { userId } = await auth()
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const supabase = createServiceClient()
  const ctx = await getCallerContext(userId, supabase, 'admin')
  if (ctx.guard) return ctx.guard

  const sheet = (new URL(req.url).searchParams.get('sheet') ?? 'people') as Sheet
  if (!SHEETS.includes(sheet)) return Response.json({ error: 'Unknown sheet' }, { status: 400 })

  const { data: event } = await supabase.from('calendar_events').select('id, start_time').eq('id', id).maybeSingle()
  if (!event) return Response.json({ error: 'Not found' }, { status: 404 })
  const file = `event-${String(event.start_time).slice(0, 10)}-${sheet}.csv`

  if (sheet === 'unmatched') {
    const { data, error } = await supabase
      .from('zoom_unmatched_participants')
      .select('name, email, minutes, status, resolved_at')
      .eq('event_id', id)
      .order('minutes', { ascending: false })
    if (error) return Response.json({ error: 'Could not load' }, { status: 500 })
    const rows = (data ?? []) as { name: string; email: string | null; minutes: number; status: string; resolved_at: string | null }[]
    return new Response(
      toCsv(['Name in Zoom', 'Email in Zoom', 'Minutes', 'Status', 'Decided at'],
        rows.map((r) => [r.name, r.email, r.minutes, r.status, at(r.resolved_at)])),
      { headers: csvHeaders(file) },
    )
  }

  const { data, error } = await supabase.rpc('hub_export_rows', { p_event_id: id })
  if (error) {
    console.error('[hub export]', error.message)
    return Response.json({ error: 'Could not load' }, { status: 500 })
  }
  const rows = (data ?? []) as ExportRow[]

  if (sheet === 'people') {
    const [header, body] = people(rows)
    return new Response(toCsv(header, body), { headers: csvHeaders(file) })
  }

  // sharers: each link's funnel, as My invites and the hub show it.
  const { data: links, error: linkError } = await supabase
    .from('event_share_links')
    .select('id, created_at, revoked_at, profiles(first_name, last_name)')
    .eq('event_id', id)
  if (linkError) return Response.json({ error: 'Could not load' }, { status: 500 })
  const linkRows = (links ?? []) as unknown as { id: string; created_at: string; revoked_at: string | null; profiles: { first_name: string | null; last_name: string | null } | null }[]
  const { data: visits, error: visitError } = linkRows.length > 0
    ? await supabase.from('share_link_visits').select('link_id, visit_day, visitor_hash, profile_id, opens, visitors').in('link_id', linkRows.map((l) => l.id))
    : { data: [], error: null }
  if (visitError) return Response.json({ error: 'Could not load' }, { status: 500 })
  const allVisits = (visits ?? []) as (VisitRow & { link_id: string })[]

  const body: CsvCell[][] = linkRows.map((l) => {
    const v = countVisits(allVisits.filter((x) => x.link_id === l.id))
    const bars = journeyFunnel(rows.filter((r) => r.share_link_id === l.id), v.visitors)
    const pct = (step: 'registered' | 'participated') => {
      const rate = step === 'registered' ? bars[1].rate : (reached(bars, 'registered') > 0 ? reached(bars, 'participated') / reached(bars, 'registered') : null)
      return rate === null ? '' : `${Math.round(rate * 100)}%`
    }
    const who = [l.profiles?.first_name, l.profiles?.last_name].filter(Boolean).join(' ')
    return [who, l.id, at(l.created_at), l.revoked_at ? 'yes' : 'no', v.opens, v.visitors,
      reached(bars, 'registered'), pct('registered'), reached(bars, 'in_meeting'), reached(bars, 'participated'), pct('participated')]
  })
  return new Response(
    toCsv(['Sharer', 'Link', 'Shared at', 'Revoked', 'Opens', 'Visitors', 'Registered', 'Registered / visitors',
      'In the meeting', 'Participated', 'Participated / registered'], body),
    { headers: csvHeaders(file) },
  )
}
