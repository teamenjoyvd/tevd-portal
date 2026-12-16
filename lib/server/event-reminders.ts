import QRCode from 'qrcode'
import type { createServiceClient } from '@/lib/supabase/service'
import { renderEmailMessage } from '@/lib/email/messages/EmailMessageView'
import { reminderInPerson, reminderOnline } from '@/lib/email/messages/tickets'
import { sendTransactionalEmail } from '@/lib/email/send'
import { joinPagePath } from '@/lib/join-link'
import { EMAIL_EVENT_COLUMNS, eventCard, toEmailEvent } from '@/lib/server/email-event'
import { emailLanguage } from '@/lib/server/email-language'
import { getBaseUrl } from '@/lib/utils/base-url'
import type { Tables } from '@/types/supabase'

type ServiceClient = ReturnType<typeof createServiceClient>
type Item = Tables<'notification_queue'>

/** One run. The cron comes back every minute while more are due. */
const BATCH = 40
/** Resend refuses bursts: at most two emails a second. */
const PACE_MS = 500
const QR_CONTENT_ID = 'ticket-qr'

/** Nothing to send, with the reason when the queue should show one. */
class Skip extends Error {}

async function remind(supabase: ServiceClient, item: Item): Promise<void> {
  const to = (item.payload as { email?: string } | null)?.email?.trim() ?? ''
  if (to === '') throw new Error('Missing recipient email in payload')
  // Its place or event is gone, and the queue row should have gone with it.
  if (item.admission_id === null || item.event_id === null) throw new Skip()

  const [event, admission, lastMail, already] = await Promise.all([
    supabase.from('calendar_events').select(`${EMAIL_EVENT_COLUMNS}, end_time, cancelled_at, tickets_cancelled_at`).eq('id', item.event_id).maybeSingle(),
    supabase.from('ticket_admissions').select('status, mode, ticket_passes!inner(status, qr_token)').eq('id', item.admission_id).maybeSingle(),
    supabase.from('notification_delivery_log').select('bounced_at').eq('admission_id', item.admission_id)
      .order('created_at', { ascending: false }).limit(1).maybeSingle(),
    supabase.from('notification_delivery_log').select('id').eq('queue_id', item.id).eq('status', 'sent').limit(1).maybeSingle(),
  ])
  for (const { error } of [event, admission, lastMail, already]) if (error) throw new Error(error.message)
  // The run that sent it died before it could say so.
  if (already.data !== null) throw new Skip()
  // A cancelled event sends no reminder (2611-DEV-825), nor does one that is over.
  if (event.data === null || event.data.cancelled_at !== null || event.data.tickets_cancelled_at !== null) throw new Skip()
  if (Date.parse(event.data.end_time) <= Date.now()) throw new Skip('skipped: the event is over')
  if (admission.data === null || admission.data.status === 'revoked' || admission.data.ticket_passes.status === 'void') throw new Skip()
  // A reminder to an address that bounced would bounce too (2611-DEV-907).
  if (lastMail.data?.bounced_at) throw new Skip('skipped: address bounced')

  const [lang, baseUrl] = await Promise.all([emailLanguage(supabase, to), getBaseUrl()])
  const details = toEmailEvent(event.data)
  const inPerson = admission.data.mode === 'in_person'
  const message = inPerson
    ? reminderInPerson(lang, { event: eventCard(lang, details, ['in_person']), qrSrc: `cid:${QR_CONTENT_ID}` })
    : reminderOnline(lang, { event: eventCard(lang, details, ['online']), joinUrl: `${baseUrl}${joinPagePath(details.id, item.admission_id)}` })
  const result = await sendTransactionalEmail({
    to,
    subject: message.subject,
    html: await renderEmailMessage(message, lang, baseUrl),
    template: item.type,
    meta: { event_id: item.event_id },
    admissionId: item.admission_id,
    queueId: item.id,
    attachments: inPerson
      ? [{ filename: 'ticket-qr.png', content: (await QRCode.toBuffer(admission.data.ticket_passes.qr_token, { width: 320, margin: 2 })).toString('base64'), contentId: QR_CONTENT_ID }]
      : undefined,
  })
  if (!result.sent) throw new Error(result.error)
}

/**
 * The `event-reminders` job (2612-DEV-1064): the reminders queued by the
 * ticket_admissions trigger. claim_due_reminders hands each to one run. A
 * failure is tried again after a pause, up to max_attempts.
 */
export async function sendEventReminders(supabase: ServiceClient, pace = PACE_MS): Promise<{ sent: number; skipped: number; failed: number }> {
  const { data: claimed, error } = await supabase.rpc('claim_due_reminders', { p_worker_id: `reminders-${crypto.randomUUID()}`, p_limit: BATCH })
  if (error) throw error

  const result = { sent: 0, skipped: 0, failed: 0 }
  for (const item of claimed ?? []) {
    const next = new Promise((resolve) => setTimeout(resolve, pace))
    let patch: Partial<Item>
    try {
      await remind(supabase, item)
      patch = { status: 'sent', sent_at: new Date().toISOString(), last_error: null }
      result.sent++
    } catch (err) {
      if (err instanceof Skip) {
        patch = { status: 'sent', sent_at: new Date().toISOString(), last_error: err.message === '' ? null : err.message }
        result.skipped++
      } else {
        patch = {
          status: item.attempts >= item.max_attempts ? 'permanently_failed' : 'failed',
          last_error: err instanceof Error ? err.message : 'error',
          send_at: new Date(Date.now() + 1000 * 2 ** item.attempts).toISOString(),
        }
        result.failed++
      }
    }
    const { error: writeError } = await supabase.from('notification_queue').update(patch).eq('id', item.id)
    if (writeError) console.error('[event-reminders] not recorded', item.id, writeError.code)
    await next
  }
  return result
}
