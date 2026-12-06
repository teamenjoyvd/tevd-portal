// ── lib/journey.ts — the invite journey, as event_journey returns it ─────────
// ADR-022. The stage and exit are computed once, in SQL
// (supabase/migrations/20261130000500_2611_feat_896_event_journey.sql); this
// file only names them and maps them for screens that still show the older
// four statuses.

export const STAGES = ['registered', 'email_received', 'clicked', 'in_meeting', 'participated'] as const
export type Stage = (typeof STAGES)[number]

/** waitlisted (2612-DEV-926): asked for a place on a full event; no place until an admin lets them in. */
export const EXITS = ['cancelled', 'revoked', 'zoom_failed', 'zoom_pending', 'no_email', 'email_unknown', 'waitlisted'] as const
export type Exit = (typeof EXITS)[number]

/** One person on one event: a ticket admission or a legacy guest registration. */
export type JourneyRow = {
  source: 'admission' | 'registration'
  id: string
  pass_id: string | null
  name: string
  /** NULL for a member's row unless the viewer is an admin. */
  email: string | null
  profile_id: string | null
  is_member: boolean
  mode: 'online' | 'in_person' | null
  admitted_via: string
  share_link_id: string | null
  sharer_profile_id: string | null
  sharer_name: string | null
  registered_at: string
  email_sent_at: string | null
  email_delivered_at: string | null
  email_bounced_at: string | null
  join_clicked_at: string | null
  in_meeting_at: string | null
  left_at: string | null
  participated_minutes: number | null
  /** report = Zoom's participants report; webhook = estimated from first join to last leave (2612-DEV-923). */
  participation_source: 'report' | 'webhook' | null
  /** 2607-DEV-593: the guest pressed "Interested in joining?"; a signal beside the stages, not a stage. */
  join_interest_at: string | null
  cancelled_at: string | null
  stage: Stage
  exit: Exit | null
}

export type LegacyStatus = 'pending' | 'confirmed' | 'attended' | 'cancelled'

/**
 * The four statuses the Registrations tab and My invites showed before the
 * journey. Kept until those screens show the stages (ADR-022 step 3).
 * attended now means really in the meeting, not a page load.
 */
export function legacyStatus(row: Pick<JourneyRow, 'stage' | 'exit'>): LegacyStatus {
  if (row.exit === 'cancelled' || row.exit === 'revoked') return 'cancelled'
  if (row.stage === 'in_meeting' || row.stage === 'participated') return 'attended'
  if (row.exit !== null) return 'pending'
  return 'confirmed'
}

/** Out of the journey: cancelled, or never confirmed before the link was revoked. */
export function isOut(row: Pick<JourneyRow, 'exit'>): boolean {
  return row.exit === 'cancelled' || row.exit === 'revoked'
}

/** The funnel's steps: a link visitor, then the journey stages (2612-DEV-938). */
export const FUNNEL_STEPS = ['opened', ...STAGES] as const
export type FunnelStep = (typeof FUNNEL_STEPS)[number]
/** n reached the step; rate = n / the previous step's n (null on the first bar or after a 0). */
export type FunnelBar = { step: FunnelStep; n: number; rate: number | null }

/**
 * The one funnel (ADR-022 §7c): every screen and export that shows a journey
 * uses this. For each stage, how many people still in the journey reached it
 * at least; stages are cumulative, so the bars never grow downwards.
 * `opened` is the unique link visitors (countVisits) and leads the funnel when
 * given; pass it only for rows that came through those links.
 */
export function journeyFunnel(rows: Pick<JourneyRow, 'stage' | 'exit'>[], opened?: number | null): FunnelBar[] {
  // Someone still waiting for a place has not registered yet.
  const live = rows.filter((r) => !isOut(r) && r.exit !== 'waitlisted')
  const counts: { step: FunnelStep; n: number }[] = STAGES.map((stage, i) => ({
    step: stage,
    n: live.filter((r) => STAGES.indexOf(r.stage) >= i).length,
  }))
  if (opened !== undefined && opened !== null) counts.unshift({ step: 'opened', n: opened })
  return counts.map((c, i) => {
    const prev = i === 0 ? 0 : counts[i - 1].n
    return { ...c, rate: prev > 0 ? c.n / prev : null }
  })
}

/** How many reached one step of a funnel. */
export function reached(bars: FunnelBar[], step: FunnelStep): number {
  return bars.find((b) => b.step === step)?.n ?? 0
}

/** One share_link_visits row. visitor_hash 'day' is a roll-up of a whole day (2612-DEV-938). */
export type VisitRow = { visit_day: string; visitor_hash: string; profile_id: string | null; opens: number; visitors?: number | null }

/**
 * Opens and unique visitors over some links' visit rows. A guest counts once
 * a day (the hash changes daily); a member once per profile across days; a
 * day rolled up after 13 months adds the visitors it kept.
 */
export function countVisits(visits: VisitRow[]): { opens: number; visitors: number } {
  const seen = new Set<string>()
  let opens = 0
  let rolled = 0
  for (const v of visits) {
    opens += v.opens
    if (v.visitor_hash === 'day') rolled += v.visitors ?? 1
    else seen.add(v.profile_id !== null ? `p:${v.profile_id}` : `${v.visit_day}:${v.visitor_hash}`)
  }
  return { opens, visitors: seen.size + rolled }
}

/** Stuck before the meeting: someone the sharer could help along. */
export function needsNudge(row: Pick<JourneyRow, 'stage' | 'exit'>): boolean {
  if (isOut(row) || row.exit === 'waitlisted') return false
  return row.stage === 'registered' || row.stage === 'email_received' || row.stage === 'clicked'
}

/** The My invites filter: 'nudge', 'cancelled', a stage, or an older status name. */
export function matchesJourneyFilter(row: Pick<JourneyRow, 'stage' | 'exit'>, filter: string): boolean {
  if (filter === '' || filter === 'all') return true
  if (filter === 'nudge') return needsNudge(row)
  if (filter === 'cancelled') return isOut(row)
  if ((STAGES as readonly string[]).includes(filter)) return row.stage === filter && !isOut(row)
  return legacyStatus(row) === filter
}

/** "pe***@example.com": enough for someone to recognise their own address. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@')
  if (at < 1) return '***'
  return `${email.slice(0, Math.min(2, at))}***${email.slice(at)}`
}
