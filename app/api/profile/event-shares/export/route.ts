// ── app/api/profile/event-shares/export/route.ts ──────────────────────────
// GET  ?format=csv   → streamed CSV download (server)
// PDF generation is handled client-side via jspdf in InvitesSection
// to avoid pdfkit/fontkit Turbopack ESM incompatibility.

import { withProfile } from '@/lib/supabase/with-profile'
import { fetchEventShares } from '@/lib/server/event-shares'
import { NextRequest } from 'next/server'
import { toCsv, csvHeaders, type CsvCell } from '@/lib/csv'
import { formatDate, formatDateTime } from '@/lib/format'

export async function GET(req: NextRequest): Promise<Response> {
  const ctx = await withProfile<{ id: string; first_name: string; last_name: string }>('id, first_name, last_name')
  if (ctx.response) return ctx.response
  const { supabase, profile } = ctx

  if (!profile) return Response.json({ error: 'Profile not found' }, { status: 404 })

  const { searchParams } = req.nextUrl
  const eventId = searchParams.get('event_id')
  const status  = searchParams.get('status')
  const method  = searchParams.get('method')
  const from    = searchParams.get('from')
  const to      = searchParams.get('to')
  const q       = searchParams.get('q')

  const { data: filtered, error } = await fetchEventShares(supabase, profile.id, {
    eventId, status, method, from, to, q,
  })
  if (error) return Response.json({ error: error.message }, { status: 500 })

  // ── CSV (lib/csv.ts: BOM, `;`, formula guard on every name) ─────────────────
  const header = ['Event Title', 'Event Date', 'Share Method', 'Shared At', 'Opens', 'Unique visitors',
    'Guest Name', 'Guest Email', 'Stage', 'In the meeting']
  const rows: CsvCell[][] = []
  for (const link of filtered ?? []) {
    const ev = link.event
    const base: CsvCell[] = [
      ev?.title ?? '', ev?.start_time ? formatDate(ev.start_time) : '', link.share_method,
      formatDateTime(link.created_at), link.opens, link.visitors,
    ]
    if (link.guests.length === 0) rows.push([...base, '', '', '', ''])
    for (const g of link.guests) {
      rows.push([...base, g.name, g.email ?? '', g.exit ?? g.stage, g.attended_at ? formatDateTime(g.attended_at) : ''])
    }
  }

  const today = new Date().toISOString().slice(0, 10)
  return new Response(toCsv(header, rows), { headers: csvHeaders(`share-history-${today}.csv`) })
}
