import { auth } from '@clerk/nextjs/server'
import { z } from 'zod'
import { createServiceClient } from '@/lib/supabase/service'
import { getCallerContext } from '@/lib/supabase/guards'
import { csvHeaders, toCsv, type CsvCell } from '@/lib/csv'
import { formatCurrency, formatDate, fromSofiaLocalInput, todayInSofia } from '@/lib/format'
import { groupStats, rate, type EventStat, type SharerStat } from '@/lib/stats'

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const Query = z.object({
  from: day.optional(),
  to: day.optional(),
  view: z.enum(['event', 'series', 'week', 'sharers']).default('event'),
  format: z.enum(['json', 'csv']).default('json'),
})

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
const pct = (r: number | null) => (r === null ? '' : `${Math.round(r * 100)}%`)

/**
 * GET /api/admin/stats (2612-DEV-940). from/to are Sofia days, both included;
 * the default is 90 days back to 30 ahead. JSON returns the per-event rows and
 * the leaderboard (the page groups them, lib/stats); CSV returns one view.
 */
export async function GET(req: Request) {
  const { userId } = await auth()
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const supabase = createServiceClient()
  const ctx = await getCallerContext(userId, supabase, 'admin')
  if (ctx.guard) return ctx.guard

  const parsed = Query.safeParse(Object.fromEntries(new URL(req.url).searchParams))
  if (!parsed.success) return Response.json({ error: 'Bad query' }, { status: 400 })
  const today = todayInSofia()
  const from = parsed.data.from ?? addDays(today, -90)
  const to = parsed.data.to ?? addDays(today, 30)
  if (from > to) return Response.json({ error: 'from is after to' }, { status: 400 })
  const window = { p_from: fromSofiaLocalInput(`${from}T00:00`), p_to: fromSofiaLocalInput(`${addDays(to, 1)}T00:00`) }

  const [events, sharers, prepaid] = await Promise.all([
    supabase.rpc('attendance_stats', window),
    supabase.rpc('sharer_stats', window),
    supabase.rpc('prepaid_pack_cents'),
  ])
  const failed = events.error ?? sharers.error ?? prepaid.error
  if (failed) {
    console.error('[admin stats]', failed.message)
    return Response.json({ error: 'Could not load' }, { status: 500 })
  }
  const eventRows = (events.data ?? []) as EventStat[]
  const sharerRows = (sharers.data ?? []) as SharerStat[]

  if (parsed.data.format === 'json') {
    return Response.json({ from, to, events: eventRows, sharers: sharerRows, prepaid_cents: Number(prepaid.data ?? 0) })
  }

  const file = `stats-${parsed.data.view}-${from}-${to}.csv`
  if (parsed.data.view === 'sharers') {
    return new Response(toCsv(
      ['Sharer', 'Links', 'Visitors', 'Registered', 'Registered / visitors', 'In the meeting', 'Participated', 'Participated / registered'],
      sharerRows.map((s): CsvCell[] => [s.name, s.links, s.visitors, s.registered, pct(rate(s.registered, s.visitors)),
        s.in_meeting, s.participated, pct(rate(s.participated, s.registered))]),
    ), { headers: csvHeaders(file) })
  }
  const rows = groupStats(eventRows, parsed.data.view)
  return new Response(toCsv(
    [parsed.data.view === 'week' ? 'Week from' : parsed.data.view === 'series' ? 'Series' : 'Event', 'Date', 'Events',
      'Registered', 'Online', 'In person', 'In the meeting', 'Participated', 'No-shows', 'No-show rate',
      'Link visitors', 'Revenue'],
    rows.map((r): CsvCell[] => [parsed.data.view === 'week' ? formatDate(`${r.label}T12:00:00Z`) : r.label,
      formatDate(r.start_time), r.events, r.registered, r.online, r.in_person, r.in_meeting, r.participated,
      r.no_show, pct(rate(r.no_show, r.finished_registered)), r.link_visitors, formatCurrency(r.revenue_cents / 100)]),
  ), { headers: csvHeaders(file) })
}
