import { renderEmailMessage } from '@/lib/email/messages/EmailMessageView'
import { oneTimeCode, placeOnline } from '@/lib/email/messages/tickets'
import { sendTransactionalEmail } from '@/lib/email/send'
import { eventCard, loadEmailEvent } from '@/lib/server/email-event'
import { emailLanguage } from '@/lib/server/email-language'
import { consumeEmailCap } from '@/lib/rate-limit'
import { getBaseUrl } from '@/lib/utils/base-url'
import { createServiceClient } from '@/lib/supabase/service'
import { CODE_TTL_MS } from './device'
import { sendPassCopy } from './pass-email'
import type { TicketAdmission } from './redeem'
import { joinPagePath } from '@/lib/join-link'

type Recipient = Pick<TicketAdmission, 'id' | 'event_id' | 'attendee_email' | 'mode' | 'pass_id'>

/** Same daily bucket as the guest emails: one cap per person, not per template. */
export const mayEmail = (email: string) =>
  consumeEmailCap({ recipient: email.toLowerCase(), windowMs: 24 * 60 * 60 * 1000, max: 10 })

/** Never throws: the admission exists whether or not the email leaves. */
export async function emailJoinLink(row: Recipient): Promise<void> {
  try {
    if (row.attendee_email !== null && (await mayEmail(row.attendee_email))) await sendJoinLinkEmail(row)
  } catch (err) {
    console.error('[tickets] link email failed', row.id, err instanceof Error ? err.name : 'error')
  }
}

/** A reminder is waiting for this place, so the email may promise one. */
async function willRemind(supabase: ReturnType<typeof createServiceClient>, admissionId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from('notification_queue').select('id').eq('admission_id', admissionId).eq('status', 'pending').limit(1).maybeSingle()
  if (error) console.error('[tickets] reminder not read', admissionId, error.code)
  return !error && data !== null
}

/**
 * The portal's join page for one admission. Never a Zoom link. An in-person
 * place has nothing to join: it gets its ticket, with the QR code the door scans
 * (2612-DEV-926).
 */
export async function sendJoinLinkEmail(row: Recipient): Promise<boolean> {
  if (row.attendee_email === null) return false
  const supabase = createServiceClient()
  if (row.mode === 'in_person') {
    const { data: pass, error } = await supabase.from('ticket_passes').select('*').eq('id', row.pass_id).maybeSingle()
    if (error) throw error
    return pass !== null && pass.status !== 'void' && (await sendPassCopy(supabase, pass, { admissionId: row.id, eventId: row.event_id }))
  }
  const event = await loadEmailEvent(supabase, row.event_id)
  if (event === null) return false
  const [lang, reminder, baseUrl] = await Promise.all([emailLanguage(supabase, row.attendee_email), willRemind(supabase, row.id), getBaseUrl()])
  const message = placeOnline(lang, { event: eventCard(lang, event, ['online']), joinUrl: `${baseUrl}${joinPagePath(row.event_id, row.id)}`, reminder })
  const result = await sendTransactionalEmail({
    to: row.attendee_email,
    subject: message.subject,
    html: await renderEmailMessage(message, lang, baseUrl),
    template: 'ticket_link',
    meta: { admission_id: row.id },
    admissionId: row.id,
  })
  return result.sent
}

export async function sendDeviceCodeEmail(row: Recipient, code: string): Promise<boolean> {
  if (row.attendee_email === null) return false
  const [lang, baseUrl] = await Promise.all([emailLanguage(createServiceClient(), row.attendee_email), getBaseUrl()])
  const message = oneTimeCode(lang, { code, minutes: CODE_TTL_MS / 60_000 })
  const result = await sendTransactionalEmail({
    to: row.attendee_email,
    subject: message.subject,
    html: await renderEmailMessage(message, lang, baseUrl),
    template: 'ticket_device_code',
    meta: { admission_id: row.id },
    admissionId: row.id,
  })
  return result.sent
}
