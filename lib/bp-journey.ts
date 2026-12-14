/**
 * ADR-024 (2612-DEV-1028): what the admin /bp page shows, from the journey log
 * and the rows already kept elsewhere. Pure, so the counts are tested alone.
 */

export type JourneyRow = {
  id: number
  at: string
  step: string
  result: string | null
  error_code: string | null
  lead_id: string | null
  device_id: string | null
  visitor_hash: string | null
}

export type SessionAdmission = {
  status: string
  join_clicked_at: string | null
  attended_online_at: string | null
  participated_minutes: number | null
}

export type Funnel = {
  opened: number
  formStarted: number
  submitted: number
  registered: number
  joinPressed: number
  inMeeting: number
  minutes: number
}

/** One person per device once known, else per daily visitor hash. */
const who = (r: JourneyRow) => r.lead_id ?? r.device_id ?? r.visitor_hash ?? `row:${r.id}`

function people(rows: JourneyRow[], step: string): number {
  return new Set(rows.filter((r) => r.step === step).map(who)).size
}

const LIVE = new Set(['pending_zoom', 'active'])

/** Each stage counts people, not page loads; the last three come from the admissions. */
export function bpFunnel(rows: JourneyRow[], admissions: SessionAdmission[]): Funnel {
  const live = admissions.filter((a) => LIVE.has(a.status))
  return {
    opened: people(rows, 'opened'),
    formStarted: people(rows, 'form_started'),
    submitted: people(rows, 'submitted'),
    registered: live.length,
    joinPressed: live.filter((a) => a.join_clicked_at !== null).length,
    inMeeting: live.filter((a) => a.attended_online_at !== null).length,
    minutes: live.reduce((sum, a) => sum + (a.participated_minutes ?? 0), 0),
  }
}

export type Failure = { reason: string; count: number; rows: JourneyRow[] }

/** Refused registrations by their code, failed Zoom registrations and page errors, most first. */
export function bpFailures(rows: JourneyRow[]): Failure[] {
  const groups = new Map<string, JourneyRow[]>()
  for (const r of rows) {
    const reason =
      r.step === 'result' && r.result === 'refused' ? `refused:${r.error_code ?? 'unknown'}`
      : r.step === 'zoom' && r.result === 'failed' ? `zoom:${r.error_code ?? 'failed'}`
      : r.step === 'page_error' ? `page:${r.error_code ?? 'error'}`
      : null
    if (reason === null) continue
    groups.set(reason, [...(groups.get(reason) ?? []), r])
  }
  return [...groups.entries()]
    .map(([reason, list]) => ({ reason, count: list.length, rows: list.sort((a, b) => b.at.localeCompare(a.at)) }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason))
}

export type TimelineEntry = { at: string; kind: string; detail: string | null; eventTitle?: string | null }

export type TimelineSource = {
  journey: (JourneyRow & { event_title?: string | null })[]
  admissions: (SessionAdmission & { created_at: string; event_title: string | null; zoom_ref: string | null })[]
  deliveries: { created_at: string; template: string; status: string; delivered_at: string | null; bounced_at: string | null }[]
  ownerChanges: { changed_at: string; from_name: string | null; to_name: string | null; note: string | null }[]
}

/** Every step of one person, oldest first. */
export function bpTimeline(src: TimelineSource): TimelineEntry[] {
  const out: TimelineEntry[] = []
  for (const r of src.journey) {
    out.push({ at: r.at, kind: r.step, detail: [r.result, r.error_code].filter(Boolean).join(' · ') || null, eventTitle: r.event_title ?? null })
  }
  for (const a of src.admissions) {
    out.push({ at: a.created_at, kind: 'registered', detail: a.status, eventTitle: a.event_title })
    if (a.join_clicked_at) out.push({ at: a.join_clicked_at, kind: 'join_clicked', detail: null, eventTitle: a.event_title })
    if (a.attended_online_at) {
      out.push({
        at: a.attended_online_at, kind: 'in_meeting',
        detail: a.participated_minutes === null ? null : `${a.participated_minutes} min`, eventTitle: a.event_title,
      })
    }
  }
  for (const d of src.deliveries) {
    out.push({ at: d.created_at, kind: 'email', detail: `${d.template} · ${d.status}` })
    if (d.delivered_at) out.push({ at: d.delivered_at, kind: 'email_delivered', detail: d.template })
    if (d.bounced_at) out.push({ at: d.bounced_at, kind: 'email_bounced', detail: d.template })
  }
  for (const c of src.ownerChanges) {
    out.push({ at: c.changed_at, kind: 'owner_changed', detail: `${c.from_name ?? '—'} → ${c.to_name ?? '—'}${c.note ? ` (${c.note})` : ''}` })
  }
  return out.sort((a, b) => a.at.localeCompare(b.at))
}
