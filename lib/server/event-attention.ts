import type { createServiceClient } from '@/lib/supabase/service'
import { MAX_ATTEMPTS } from '@/lib/server/event-cancellations'

type ServiceClient = ReturnType<typeof createServiceClient>

/** A cancelled event whose finalisation is not done in time (2611-DEV-829). */
export type FailedItem = { id: string; title: string; start_time: string; cancelled_at: string; errors: string[] }
/** Restored after its notices went out; ticket consequences stand. */
export type RestoredItem = { id: string; title: string; start_time: string; cancel_finalised_at: string }
/** A paid ticket for this one event, which was cancelled: refunded by hand in Stripe. */
export type RefundItem = {
  pass_id: string
  event_id: string
  event_title: string
  holder_name: string
  holder_email: string
  total_cents: number
  currency: string
  stripe_url: string
}
/**
 * 2611-DEV-905: an upcoming or just-started event whose people are stuck before
 * the meeting, or whose roles are not all filled. Links to the event hub.
 */
export type JourneyItem = { id: string; title: string; start_time: string; no_email: number; zoom_failed: number; unfilled_roles: number }
/** 2612-DEV-917: a Zoom webinar nobody has linked or ignored yet; 'refused' says which Zoom setting blocks it. */
export type ZoomItem = { webinar_id: string; topic: string; start_time: string | null; status: 'new' | 'refused'; reason: 'type' | 'registration' | 'approval' | null }
/** 2612-DEV-923: a session whose minutes were estimated because Zoom gave no participants report. */
export type EstimatedItem = { id: string; title: string; start_time: string }
export type EventAttention = {
  failed: FailedItem[]
  restored: RestoredItem[]
  refunds: RefundItem[]
  journey: JourneyItem[]
  zoom: ZoomItem[]
  estimated: EstimatedItem[]
  /** 2612-DEV-923: false when the Resend webhook isn't arriving, so "no email" can't be trusted. */
  email_tracking_ok: boolean
}

/** Estimated sessions stay listed for a week after they were settled. */
export const ESTIMATED_BACK_MS = 7 * 24 * 60 * 60_000

/** From three hours before now (still worth fixing) to two weeks ahead. */
export const JOURNEY_BACK_MS = 3 * 60 * 60_000
export const JOURNEY_AHEAD_MS = 14 * 24 * 60 * 60_000
/**
 * Every event starts with the default roles (HOST, SPEAKER, PRODUCTS), so an
 * open role is only worth a card when the event is close: within a day.
 */
export const ROLES_AHEAD_MS = 24 * 60 * 60_000

/**
 * Longer than the Google grace (30 min) plus a job lease (10 min) and a run
 * (5 min): an event still unfinalised after this needs a person.
 */
export const OVERDUE_MS = 60 * 60_000

/** The admin calendar's Needs attention list. Each item leaves once resolved. */
export async function listEventAttention(supabase: ServiceClient, now = new Date()): Promise<EventAttention> {
  const [failed, restored, refunds, journey, zoom, estimated, tracking] = await Promise.all([
    failedFinalisations(supabase, now),
    restoredAfterFinalisation(supabase),
    refundsOwed(supabase),
    journeyProblems(supabase, now),
    zoomWebinars(supabase, now),
    estimatedSessions(supabase, now),
    supabase.rpc('email_tracking_ok'),
  ])
  if (tracking.error) throw tracking.error
  return { failed, restored, refunds, journey, zoom, estimated, email_tracking_ok: tracking.data !== false }
}

/**
 * Sessions settled in the last week whose minutes came from the webhook
 * (first join to last leave) because Zoom refused or never produced its report.
 */
async function estimatedSessions(supabase: ServiceClient, now: Date): Promise<EstimatedItem[]> {
  const { data: events, error } = await supabase
    .from('calendar_events')
    .select('id, title, start_time')
    .gte('participation_settled_at', new Date(now.getTime() - ESTIMATED_BACK_MS).toISOString())
    .order('start_time', { ascending: false })
  if (error) throw error
  if (!events || events.length === 0) return []
  const { data: rows, error: rowsError } = await supabase
    .from('ticket_admissions')
    .select('event_id')
    .in('event_id', events.map((e) => e.id))
    .eq('participation_source', 'webhook')
  if (rowsError) throw rowsError
  const estimated = new Set((rows ?? []).map((r) => r.event_id))
  return events.filter((e) => estimated.has(e.id)).map((e) => ({ id: e.id, title: e.title, start_time: e.start_time }))
}

/**
 * Webinars discovery found that still need a decision. Read from the table the
 * job fills; never calls Zoom here. One that started over a day ago drops off.
 */
async function zoomWebinars(supabase: ServiceClient, now: Date): Promise<ZoomItem[]> {
  const { data, error } = await supabase
    .from('zoom_webinar_discoveries')
    .select('webinar_id, topic, start_time, status, reason')
    .in('status', ['new', 'refused'])
    .or(`start_time.is.null,start_time.gte.${new Date(now.getTime() - 86_400_000).toISOString()}`)
    .order('start_time', { ascending: true, nullsFirst: false })
  if (error) throw error
  return (data ?? []).map((r) => ({
    webinar_id: r.webinar_id,
    topic: r.topic,
    start_time: r.start_time,
    status: r.status as ZoomItem['status'],
    reason: r.reason as ZoomItem['reason'],
  }))
}

async function journeyProblems(supabase: ServiceClient, now: Date): Promise<JourneyItem[]> {
  const { data: events, error } = await supabase
    .from('calendar_events')
    .select('id, title, start_time')
    .is('cancelled_at', null)
    .gte('start_time', new Date(now.getTime() - JOURNEY_BACK_MS).toISOString())
    .lte('start_time', new Date(now.getTime() + JOURNEY_AHEAD_MS).toISOString())
    .order('start_time')
  if (error) throw error
  if (!events || events.length === 0) return []
  const ids = events.map((e) => e.id)

  const [slots, approved, rows] = await Promise.all([
    supabase.from('event_role_slots').select('event_id, role_label').in('event_id', ids),
    supabase.from('event_role_requests').select('event_id, role_label').in('event_id', ids).eq('status', 'approved'),
    Promise.all(ids.map((id) => supabase.rpc('journey_rows', { p_event_id: id }))),
  ])
  if (slots.error) throw slots.error
  if (approved.error) throw approved.error

  const filled = new Set((approved.data ?? []).map((r) => `${r.event_id}|${r.role_label}`))
  return events.flatMap((e, i) => {
    const { data: people, error: rowError } = rows[i]
    if (rowError) throw rowError
    const exits = (people ?? []).map((r) => r.exit)
    const item: JourneyItem = {
      id: e.id,
      title: e.title,
      start_time: e.start_time,
      no_email: exits.filter((x) => x === 'no_email').length,
      zoom_failed: exits.filter((x) => x === 'zoom_failed').length,
      unfilled_roles: Date.parse(e.start_time) - now.getTime() > ROLES_AHEAD_MS
        ? 0
        : (slots.data ?? []).filter((s) => s.event_id === e.id && !filled.has(`${e.id}|${s.role_label}`)).length,
    }
    return item.no_email + item.zoom_failed + item.unfilled_roles > 0 ? [item] : []
  })
}

async function failedFinalisations(supabase: ServiceClient, now: Date): Promise<FailedItem[]> {
  const { data: pending, error } = await supabase
    .from('calendar_events')
    .select('id, title, start_time, cancelled_at')
    .not('cancelled_at', 'is', null)
    .is('cancel_finalised_at', null)
    .order('cancelled_at')
  if (error) throw error
  if (!pending || pending.length === 0) return []

  const { data: notices, error: noticeError } = await supabase
    .from('event_cancel_notices')
    .select('event_id, recipient, attempts, last_error')
    .in('event_id', pending.map((e) => e.id))
    .is('sent_at', null)
  if (noticeError) throw noticeError

  const out: FailedItem[] = []
  for (const event of pending) {
    if (event.cancelled_at === null) continue
    const unsent = (notices ?? []).filter((n) => n.event_id === event.id)
    const gaveUp = unsent.some((n) => n.attempts >= MAX_ATTEMPTS)
    const overdue = now.getTime() - Date.parse(event.cancelled_at) > OVERDUE_MS
    if (!gaveUp && !overdue) continue
    out.push({
      id: event.id,
      title: event.title,
      start_time: event.start_time,
      cancelled_at: event.cancelled_at,
      // Who the job could not reach, and why. An overdue event with none failed outright before any notice.
      errors: unsent.map((n) => `${n.recipient.replace(/^(email|profile):/, '')}: ${n.last_error ?? 'not sent'}`),
    })
  }
  return out
}

async function restoredAfterFinalisation(supabase: ServiceClient): Promise<RestoredItem[]> {
  const { data, error } = await supabase
    .from('calendar_events')
    .select('id, title, start_time, cancel_finalised_at')
    .is('cancelled_at', null)
    .not('cancel_finalised_at', 'is', null)
    .order('start_time')
  if (error) throw error
  return (data ?? []).flatMap((e) => (e.cancel_finalised_at === null ? [] : [{ ...e, cancel_finalised_at: e.cancel_finalised_at }]))
}

/**
 * The epic's open question (#821): a paid ticket bound to one event has nothing
 * to extend. Until the owner decides, each such active pass on a cancelled
 * event is listed so it can be refunded in Stripe; `charge.refunded` voids the
 * pass, which takes it off the list.
 */
async function refundsOwed(supabase: ServiceClient): Promise<RefundItem[]> {
  const { data: events, error } = await supabase
    .from('calendar_events')
    .select('id, title')
    .not('cancelled_at', 'is', null)
  if (error) throw error
  if (!events || events.length === 0) return []

  const { data: products, error: productError } = await supabase
    .from('ticket_products')
    .select('id, event_id')
    .in('event_id', events.map((e) => e.id))
    .is('validity_days', null)
    .gt('price_cents', 0)
  if (productError) throw productError
  if (!products || products.length === 0) return []

  const { data: passes, error: passError } = await supabase
    .from('ticket_passes')
    .select('id, product_id, holder_name, holder_email, ticket_orders(total_cents, currency, stripe_checkout_session_id)')
    .in('product_id', products.map((p) => p.id))
    .eq('status', 'active')
    .not('order_id', 'is', null)
  if (passError) throw passError

  const eventOf = new Map(products.map((p) => [p.id, p.event_id]))
  const titleOf = new Map(events.map((e) => [e.id, e.title]))
  return (passes ?? []).flatMap((pass) => {
    const eventId = eventOf.get(pass.product_id)
    const order = pass.ticket_orders
    if (!eventId || !order) return []
    return [{
      pass_id: pass.id,
      event_id: eventId,
      event_title: titleOf.get(eventId) ?? '',
      holder_name: pass.holder_name,
      holder_email: pass.holder_email,
      total_cents: order.total_cents,
      currency: order.currency,
      stripe_url: `https://dashboard.stripe.com/search?query=${encodeURIComponent(order.stripe_checkout_session_id ?? pass.holder_email)}`,
    }]
  })
}

/** Run the finalisation again at the next job run, with a fresh three tries per address. */
export async function retryFinalisation(supabase: ServiceClient, id: string): Promise<boolean> {
  const { data, error } = await supabase
    .from('calendar_events')
    .update({ cancel_finalise_at: new Date().toISOString() })
    .eq('id', id)
    .not('cancelled_at', 'is', null)
    .is('cancel_finalised_at', null)
    .select('id')
    .maybeSingle()
  if (error) throw error
  if (data === null) return false
  const { error: resetError } = await supabase
    .from('event_cancel_notices')
    .update({ attempts: 0 })
    .eq('event_id', id)
    .is('sent_at', null)
  if (resetError) throw resetError
  return true
}

/** The admin has dealt with a restore that came after the notices. */
export async function markRestoredHandled(supabase: ServiceClient, id: string): Promise<boolean> {
  const { data, error } = await supabase
    .from('calendar_events')
    .update({ cancel_finalised_at: null })
    .eq('id', id)
    .is('cancelled_at', null)
    .not('cancel_finalised_at', 'is', null)
    .select('id')
    .maybeSingle()
  if (error) throw error
  return data !== null
}
