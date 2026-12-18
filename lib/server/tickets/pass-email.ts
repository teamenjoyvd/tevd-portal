import QRCode from 'qrcode'
import type { createServiceClient } from '@/lib/supabase/service'
import { renderEmailMessage } from '@/lib/email/messages/EmailMessageView'
import { placeInPerson, placeOnline, ticketForOne, ticketForSeveral, ticketToForward, type Ticket } from '@/lib/email/messages/tickets'
import { inLang, places, type EmailMessage, type Lang } from '@/lib/email/messages/types'
import { sendTransactionalEmail } from '@/lib/email/send'
import { joinPagePath } from '@/lib/join-link'
import { eventCard, loadEmailEvent, type EmailEvent } from '@/lib/server/email-event'
import { DEFAULT_EMAIL_LANG, emailLanguages } from '@/lib/server/email-language'
import { getBaseUrl } from '@/lib/utils/base-url'
import type { AttendMode } from './flow'
import { sessionForPass } from './next-session'
import type { TicketPass } from './passes'

type ServiceClient = ReturnType<typeof createServiceClient>

export const MAX_EMAIL_ATTEMPTS = 3
const CLAIM_HOLD_MS = 2 * 60_000
const QR_CONTENT_ID = 'ticket-qr'

/** `email_attempts` is the compare-and-swap value, so two senders cannot both win. */
async function claim(supabase: ServiceClient, passId: string): Promise<TicketPass | null> {
  const { data: pass, error } = await supabase.from('ticket_passes').select('*').eq('id', passId).maybeSingle()
  if (error) throw error
  if (pass === null || pass.email_sent_at !== null || pass.status === 'void') return null
  if (pass.email_attempts >= MAX_EMAIL_ATTEMPTS) return null
  if (pass.email_claimed_at !== null && Date.parse(pass.email_claimed_at) > Date.now() - CLAIM_HOLD_MS) return null

  const { data, error: claimError } = await supabase
    .from('ticket_passes')
    .update({ email_claimed_at: new Date().toISOString(), email_attempts: pass.email_attempts + 1 })
    .eq('id', passId)
    .is('email_sent_at', null)
    .eq('email_attempts', pass.email_attempts)
    .select()
    .maybeSingle()
  if (claimError) throw claimError
  return data
}

/** Returns true when this call sent the email. */
export async function sendPassEmail(supabase: ServiceClient, passId: string, boughtFor: string | null = null): Promise<boolean> {
  const pass = await claim(supabase, passId)
  if (pass === null || !(await sendPassCopy(supabase, pass, { eventId: boughtFor }))) return false

  const { error } = await supabase
    .from('ticket_passes')
    .update({ email_sent_at: new Date().toISOString() })
    .eq('id', pass.id)
  if (error) console.error('[tickets] email sent but not marked', pass.id)
  return true
}

type Order = { of: number; buyerEmail: string }

async function orderOf(supabase: ServiceClient, pass: TicketPass): Promise<Order | null> {
  if (pass.order_id === null) return null
  const { data, error } = await supabase.from('ticket_orders').select('quantity, buyer_email').eq('id', pass.order_id).maybeSingle()
  if (error) throw error
  return data === null ? null : { of: data.quantity, buyerEmail: data.buyer_email }
}

/** The holder's language, else the buyer's: a friend they bought for has used the site in none. */
async function passLanguage(supabase: ServiceClient, pass: TicketPass, order: Order | null): Promise<Lang> {
  try {
    const known = await emailLanguages(supabase, [pass.holder_email, order?.buyerEmail ?? ''])
    const of = (email: string | undefined) => known.get((email ?? '').trim().toLowerCase())
    return of(pass.holder_email) ?? of(order?.buyerEmail) ?? DEFAULT_EMAIL_LANG
  } catch (err) {
    console.error('[tickets] no language for the ticket email', pass.id, err instanceof Error ? err.name : 'error')
    return DEFAULT_EMAIL_LANG
  }
}

/** `placeId`: the place it is sent for, when there is one. `outlives`: the ticket is good for later sessions too. */
type Session = { event: EmailEvent; modes: AttendMode[]; free: boolean; outlives: boolean; placeId: string | null }

/**
 * The event the email is about: the place it is sent for, or the session the
 * ticket opens next (2612-DEV-1055). A failed lookup leaves the event out; the
 * ticket still goes.
 */
async function sessionOf(supabase: ServiceClient, pass: TicketPass, admissionId: string | undefined, eventId: string | null): Promise<Session | null> {
  try {
    const { data: product, error } = await supabase.from('ticket_products').select('kind, series_key').eq('id', pass.product_id).maybeSingle()
    if (error) throw error
    const free = product?.kind === 'free_registration'
    const outlives = !free && (product?.series_key ?? null) !== null
    if (admissionId !== undefined || free) {
      const places = supabase.from('ticket_admissions').select('id, event_id, mode').is('cancelled_at', null)
      const { data: place, error: placeError } = await (admissionId !== undefined ? places.eq('id', admissionId) : places.eq('pass_id', pass.id))
        .order('created_at', { ascending: false }).limit(1).maybeSingle()
      if (placeError) throw placeError
      const event = place === null ? null : await loadEmailEvent(supabase, place.event_id)
      return place === null || event === null ? null : { event, modes: [place.mode as AttendMode], free, outlives, placeId: place.id }
    }
    const session = await sessionForPass(supabase, pass, eventId)
    const event = session === null ? null : await loadEmailEvent(supabase, session.id)
    return event === null ? null : { event, modes: event.modes, free, outlives, placeId: null }
  } catch (err) {
    console.error('[tickets] no event for the ticket email', pass.id, err instanceof Error ? err.name : 'error')
    return null
  }
}

function passMessage(lang: Lang, pass: TicketPass, order: Order | null, session: Session | null, baseUrl: string): EmailMessage {
  const qrSrc = `cid:${QR_CONTENT_ID}`
  // A free event takes no code: its place has a link of its own, or the QR code.
  if (session !== null && session.free && session.placeId !== null) {
    const event = eventCard(lang, session.event, session.modes)
    return session.modes[0] === 'in_person'
      ? placeInPerson(lang, { event, qrSrc })
      : placeOnline(lang, { event, joinUrl: `${baseUrl}${joinPagePath(session.event.id, session.placeId)}`, reminder: false })
  }
  const several = pass.entries_total > 1
  // A ticket for several events may meet one in a room later: it keeps both ways in.
  // 2612-DEV-1078: a single bought with a held place says only how it was bought.
  const held = pass.hold_mode === 'online' || pass.hold_mode === 'in_person' ? pass.hold_mode : null
  const modes: AttendMode[] = held !== null ? [held]
    : session === null || several ? ['online', 'in_person'] : session.modes
  const ticket: Ticket = {
    event: session === null ? null : {
      ...eventCard(lang, session.event, held !== null ? [held] : session.modes),
      ...(several ? { place: places.next(inLang(lang)) } : {}),
    },
    online: modes.includes('online'),
    inPerson: modes.includes('in_person'),
    code: pass.unlock_code,
    joinUrl: session === null ? null : `${baseUrl}/events/${session.event.id}/join`,
    qrSrc,
    paid: pass.order_id !== null,
    expires: session === null || session.outlives ? pass.expires_at : undefined,
  }
  // 2611-DEV-871: a ticket after the first that the buyer holds was left unnamed
  // at checkout, which guarantees named tickets a different email.
  if (order !== null && order.of > 1 && pass.order_seq > 1 && order.buyerEmail.toLowerCase() === pass.holder_email.toLowerCase()) {
    return ticketToForward(lang, { ...ticket, n: pass.order_seq, of: order.of })
  }
  return several ? ticketForSeveral(lang, { ...ticket, entries: pass.entries_total, expires: pass.expires_at }) : ticketForOne(lang, ticket)
}

/**
 * Sends the pass to its own address again. The caller limits it. `eventId`: the
 * session the email should link to; `admissionId`: the place it is sent for.
 */
export async function sendPassCopy(
  supabase: ServiceClient,
  pass: TicketPass,
  { admissionId, eventId = null }: { admissionId?: string; eventId?: string | null } = {},
): Promise<boolean> {
  const order = await orderOf(supabase, pass)
  const lang = await passLanguage(supabase, pass, order)
  const baseUrl = await getBaseUrl()
  const message = passMessage(lang, pass, order, await sessionOf(supabase, pass, admissionId, eventId), baseUrl)
  const qr = message.qrSrc === undefined ? null : await QRCode.toBuffer(pass.qr_token, { width: 320, margin: 2 })
  const result = await sendTransactionalEmail({
    to: pass.holder_email,
    subject: message.subject,
    html: await renderEmailMessage(message, lang, baseUrl),
    template: 'ticket_pass',
    meta: admissionId === undefined ? { pass_id: pass.id } : { pass_id: pass.id, admission_id: admissionId },
    admissionId,
    attachments: qr === null ? undefined : [{ filename: 'ticket-qr.png', content: qr.toString('base64'), contentId: QR_CONTENT_ID }],
  })
  return result.sent
}

/** Paid passes whose email never left. After the third attempt staff handle it (#779). */
export async function retryPassEmails(supabase: ServiceClient): Promise<{ sent: number }> {
  const { data, error } = await supabase
    .from('ticket_passes')
    .select('id')
    .not('order_id', 'is', null)
    .eq('status', 'active')
    .is('email_sent_at', null)
    .lt('email_attempts', MAX_EMAIL_ATTEMPTS)
    .limit(50)
  if (error) throw error
  let sent = 0
  for (const { id } of data) {
    try {
      if (await sendPassEmail(supabase, id)) sent++
    } catch (err) {
      console.error('[tickets] email retry failed', id, err instanceof Error ? err.name : 'error')
    }
  }
  return { sent }
}
