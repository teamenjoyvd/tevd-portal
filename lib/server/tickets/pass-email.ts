import * as React from 'react'
import QRCode from 'qrcode'
import type { createServiceClient } from '@/lib/supabase/service'
import { sendTransactionalEmail } from '@/lib/email/send'
import { renderEmailTemplate } from '@/lib/email/templates/render'
import { TicketPassEmail, type TicketJoinPage, type TicketPlace } from '@/lib/email/templates/TicketPassEmail'
import { formatDate, formatDateTime } from '@/lib/format'
import { getBaseUrl } from '@/lib/utils/base-url'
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

/**
 * 2611-DEV-871: where a pass sits in a bulk order. A ticket after the first that
 * is held by the buyer was left unnamed at checkout, which guarantees named
 * tickets a different email: the buyer forwards it.
 */
async function placeInOrder(supabase: ServiceClient, pass: TicketPass): Promise<TicketPlace | null> {
  if (pass.order_id === null) return null
  const { data, error } = await supabase.from('ticket_orders').select('quantity, buyer_email').eq('id', pass.order_id).maybeSingle()
  if (error) throw error
  if (data === null || data.quantity <= 1) return null
  const forward = pass.order_seq > 1 && data.buyer_email.toLowerCase() === pass.holder_email.toLowerCase()
  return { n: pass.order_seq, of: data.quantity, forward }
}

/** 2612-DEV-1055: where the code is entered. A failed lookup leaves the link out; the ticket still goes. */
async function joinPage(supabase: ServiceClient, pass: TicketPass, eventId: string | null): Promise<TicketJoinPage | null> {
  try {
    const session = await sessionForPass(supabase, pass, eventId)
    if (session === null) return null
    return { url: `${await getBaseUrl()}/events/${session.id}/join`, when: formatDateTime(session.start_time) }
  } catch (err) {
    console.error('[tickets] no join page for the ticket email', pass.id, err instanceof Error ? err.name : 'error')
    return null
  }
}

/** Sends the pass to its own address again. The caller limits it. `eventId`: the session the email should link to. */
export async function sendPassCopy(
  supabase: ServiceClient,
  pass: TicketPass,
  { admissionId, eventId = null }: { admissionId?: string; eventId?: string | null } = {},
): Promise<boolean> {
  const place = await placeInOrder(supabase, pass)
  const qr = await QRCode.toBuffer(pass.qr_token, { width: 320, margin: 2 })
  const html = await renderEmailTemplate(
    React.createElement(TicketPassEmail, {
      name: pass.holder_name,
      code: pass.unlock_code,
      paid: pass.order_id !== null,
      entries: pass.entries_total,
      expiresLabel: formatDate(pass.expires_at),
      qrSrc: `cid:${QR_CONTENT_ID}`,
      place,
      join: await joinPage(supabase, pass, eventId),
    }),
  )
  const result = await sendTransactionalEmail({
    to: pass.holder_email,
    // Its own subject per ticket, so a mail client does not fold them into one thread.
    subject: place === null ? 'Вашият билет / Your ticket' : `Вашият билет / Your ticket (${place.n}/${place.of})`,
    html,
    template: 'ticket_pass',
    meta: admissionId === undefined ? { pass_id: pass.id } : { pass_id: pass.id, admission_id: admissionId },
    admissionId,
    attachments: [{ filename: 'ticket-qr.png', content: qr.toString('base64'), contentId: QR_CONTENT_ID }],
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
