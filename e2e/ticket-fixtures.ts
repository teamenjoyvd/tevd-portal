import { expect, type APIRequestContext } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { randomInt, randomUUID } from 'crypto'
import { isSafeSupabaseTarget } from '../scripts/lib/safe-supabase-target'
import { fromSofiaLocalInput, todayInSofia } from '../lib/format'
import { E2E_SYNC_SECRET, FAKE_URL, FAKE_WEBINAR } from './fakes/config.mjs'

type Registrant = { id: string; session: string; email: string; name: string; status: string; link: string }
type Email = { id: string; to: string | string[]; subject: string; html: string }
export type FakeState = { registrants: Registrant[]; emails: Email[]; requests: { method: string; path: string }[] }

async function fake(path: string, body?: unknown): Promise<Response> {
  return fetch(`${FAKE_URL}${path}`, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) })
}

/** A reused dev server was started without the fakes: its Zoom and emails would be real. */
export async function requireFakes(request: APIRequestContext): Promise<void> {
  const res = await request.post('/api/internal/jobs/e2e-probe', { headers: { 'x-sync-secret': E2E_SYNC_SECRET } })
  expect(
    res.status(),
    'The dev server on :3400 runs without the E2E fakes. Stop it (find it with `lsof -ti :3400`) and let Playwright start its own.',
  ).toBe(404)
  expect((await fake('/health')).status).toBe(200)
}

export function randomIp(): string {
  return `198.18.${randomInt(256)}.${randomInt(1, 255)}`
}

/** Everything a run creates hangs off its own events and email addresses, and `cleanup` removes it. */
/**
 * Deletes every ticket row of the events (audit, admissions, passes, orders,
 * products), in the order the RESTRICT foreign keys need, so the events
 * themselves can then be deleted. Returns the admission ids it removed.
 */
/**
 * 2612-DEV-934: a free place, as the register page or member Attend writes it
 * (guest_registrations is frozen). Clear it with clearEventTickets.
 */
export async function seedFreePlace(
  sb: SupabaseClient,
  p: { eventId: string; name: string; email: string; mode: 'online' | 'in_person'; profileId?: string | null; shareLinkId?: string | null },
): Promise<{ admissionId: string; passId: string }> {
  const { data: codes, error: codeError } = await sb.rpc('new_pass_codes')
  if (codeError) throw new Error(`pass codes: ${codeError.message}`)
  const c = (Array.isArray(codes) ? codes[0] : codes) as { unlock_code: string; qr_token: string }
  const { data, error } = await sb.rpc('register_free_admission', {
    p_event_id: p.eventId,
    p_name: p.name,
    p_email: p.email,
    p_profile_id: p.profileId ?? null,
    p_mode: p.mode,
    p_admitted_via: 'registration',
    p_actor: null,
    p_unlock_code: c.unlock_code,
    p_qr_token: c.qr_token,
  })
  if (error) throw new Error(`seed free place: ${error.message}`)
  const admission = (data as { admission: { id: string; pass_id: string } }).admission
  if (p.shareLinkId) {
    const { error: linkError } = await sb.from('ticket_admissions').update({ share_link_id: p.shareLinkId }).eq('id', admission.id)
    if (linkError) throw new Error(`credit share link: ${linkError.message}`)
  }
  return { admissionId: admission.id, passId: admission.pass_id }
}

export async function clearEventTickets(sb: SupabaseClient, eventIds: string[]): Promise<{ admissions: string[] }> {
  const ok = async (step: PromiseLike<{ error: unknown }>) => {
    const { error } = await step
    if (error) throw error
  }
  const select = async (table: string, column: string, values: string[]) => {
    if (values.length === 0) return [] as string[]
    const { data, error } = await sb.from(table).select('id').in(column, values)
    if (error) throw error
    return data.map((r) => r.id as string)
  }
  const products = await select('ticket_products', 'event_id', eventIds)
  const admissions = await select('ticket_admissions', 'event_id', eventIds)
  const { data: held, error } = admissions.length === 0
    ? { data: [] as { pass_id: string }[], error: null }
    : await sb.from('ticket_admissions').select('pass_id').in('id', admissions)
  if (error) throw error
  const passes = [...new Set([...(await select('ticket_passes', 'product_id', products)), ...held.map((r) => r.pass_id)])]
  if (admissions.length > 0) await ok(sb.from('ticket_audit').delete().in('admission_id', admissions))
  if (passes.length > 0) await ok(sb.from('ticket_audit').delete().in('pass_id', passes))
  if (admissions.length > 0) await ok(sb.from('ticket_admissions').delete().in('id', admissions))
  if (passes.length > 0) await ok(sb.from('ticket_passes').delete().in('id', passes))
  if (products.length > 0) await ok(sb.from('ticket_orders').delete().in('product_id', products))
  if (products.length > 0) await ok(sb.from('ticket_products').delete().in('id', products))
  return { admissions }
}

export class TicketRun {
  readonly id = randomUUID().slice(0, 8)
  readonly sb: SupabaseClient
  private events: { id: string; session: string }[] = []
  private ips: string[] = []

  constructor() {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
    if (!isSafeSupabaseTarget(url)) throw new Error('Ticket specs need local or DEV Supabase')
    this.sb = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY ?? '')
  }

  /** A fresh client IP, so rate limits never carry over between tests; `cleanup` frees its slots. */
  ip(): string {
    const ip = randomIp()
    this.ips.push(ip)
    return ip
  }

  email(who: string): string {
    return `e2e-ticket-${this.id}-${who}@example.com`
  }

  async event(fields: Record<string, unknown> = {}): Promise<{ id: string; session: string; title: string }> {
    const session = `e2e-${this.id}-${this.events.length}`
    const title = `E2E Ticket ${session}`
    const midnight = Date.parse(fromSofiaLocalInput(`${todayInSofia()}T00:00`))
    const { data, error } = await this.sb
      .from('calendar_events')
      .insert({
        title,
        source: 'zoom',
        start_time: new Date(Math.max(Date.now() - 5 * 60_000, midnight)).toISOString(),
        end_time: new Date(Date.now() + 2 * 3_600_000).toISOString(),
        week_number: 1,
        access_roles: ['guest', 'member', 'core', 'admin'],
        zoom_event_ref: FAKE_WEBINAR,
        zoom_session_ref: session,
        ...fields,
      })
      .select('id')
      .single()
    if (error) throw error
    this.events.push({ id: data.id, session })
    return { id: data.id, session, title }
  }

  async product(eventId: string, kind: 'single' | 'pack' | 'free_registration'): Promise<string> {
    const { data, error } = await this.sb
      .from('ticket_products')
      .insert({ event_id: eventId, kind, price_cents: kind === 'free_registration' ? 0 : 500, entries: kind === 'pack' ? 5 : 1 })
      .select('id')
      .single()
    if (error) throw error
    return data.id
  }

  async state(): Promise<FakeState> {
    return (await fake('/state')).json()
  }

  /** Emails arrive after the response, so wait for them. */
  async emailsTo(address: string, atLeast = 1): Promise<Email[]> {
    let found: Email[] = []
    await expect
      .poll(async () => {
        found = (await this.state()).emails.filter((e) => [e.to].flat().includes(address))
        return found.length
      }, { timeout: 20_000, message: `emails to ${address}` })
      .toBeGreaterThanOrEqual(atLeast)
    return found
  }

  async failZoom(session: string, method: 'POST' | 'PUT' | 'DELETE', status = 500, times = 1): Promise<void> {
    await fake('/fail', { session, method, status, times })
  }

  async runJob(request: APIRequestContext, job: string): Promise<void> {
    const res = await request.post(`/api/internal/jobs/${job}`, { headers: { 'x-sync-secret': E2E_SYNC_SECRET } })
    expect(res.status(), job).toBe(200)
  }

  async cleanup(): Promise<void> {
    const ok = async (step: PromiseLike<{ error: unknown }>) => {
      const { error } = await step
      if (error) throw error
    }
    const ids = this.events.map((e) => e.id)
    const { admissions } = await clearEventTickets(this.sb, ids)
    if (ids.length > 0) await ok(this.sb.from('calendar_events').delete().in('id', ids))
    await ok(this.sb.from('notification_delivery_log').delete().like('recipient', `e2e-ticket-${this.id}-%`))
    // 2612-DEV-1027: the run's /bp leads, with who invited them.
    await ok(this.sb.from('leads').delete().like('email', `e2e-ticket-${this.id}-%`))
    await ok(this.sb.from('email_languages').delete().like('email', `e2e-ticket-${this.id}-%`))
    // Rate-limit slots the run consumed: its recipients, IPs, events and admissions.
    await ok(this.sb.from('rate_limit_events').delete().like('bucket_key', `email:e2e-ticket-${this.id}-%`))
    const keys = [
      ...this.ips.flatMap((ip) => [`ticket-checkout:${ip}`, `ticket-code:ip:${ip}`]),
      ...ids.map((id) => `guest-reg:event:${id}`),
      ...admissions.map((id) => `ticket-device:${id}`),
    ]
    if (keys.length > 0) await ok(this.sb.from('rate_limit_events').delete().in('bucket_key', keys))
    for (const ip of this.ips) await ok(this.sb.from('rate_limit_events').delete().like('bucket_key', `bp-device:${ip}:%`))
    if (this.ips.length > 0) await ok(this.sb.from('rate_limit_events').delete().in('bucket_key', this.ips.map((ip) => `bp-step:${ip}`)))
    for (const { session } of this.events) await fake('/forget', { session, emailPart: `e2e-ticket-${this.id}-` })
  }
}
