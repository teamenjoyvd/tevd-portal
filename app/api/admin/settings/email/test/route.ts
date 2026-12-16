import { auth } from '@clerk/nextjs/server'
import QRCode from 'qrcode'
import { z } from 'zod'
import { renderEmailMessage } from '@/lib/email/messages/EmailMessageView'
import { emailSampleGroups } from '@/lib/email/messages/samples'
import { sendTransactionalEmail } from '@/lib/email/send'
import { consumeEmailCap } from '@/lib/rate-limit'
import { requireAdmin } from '@/lib/supabase/guards'
import { createServiceClient } from '@/lib/supabase/service'
import { getBaseUrl } from '@/lib/utils/base-url'

const TEMPLATE = 'email_test'
const QR_CONTENT_ID = 'ticket-qr'
/** Of the 100 a day the free plan allows: the rest is for real emails (2612-DEV-1072). */
const STOP_AT = 60
const body = z.object({ id: z.string(), lang: z.enum(['bg', 'en']), to: z.string().trim().pipe(z.email().max(320)) })

/** 2612-DEV-1070: one email from Email preview, with its made-up data, to a real inbox. */
export async function POST(req: Request) {
  const { userId } = await auth()
  if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const guard = await requireAdmin(userId, createServiceClient())
  if (guard) return guard

  const input = body.safeParse(await req.json().catch(() => null))
  if (!input.success) return Response.json({ error: 'Enter a valid email address' }, { status: 400 })
  const { id, lang, to } = input.data
  const samples = emailSampleGroups.flatMap((g) => g.samples)
  const at = samples.findIndex((s) => s.id === id)
  const sample = samples[at]
  if (sample === undefined) return Response.json({ error: 'Unknown email' }, { status: 404 })
  // Room for every email in both languages, twice an hour.
  if (!(await consumeEmailCap({ recipient: to.toLowerCase(), template: TEMPLATE, windowMs: 60 * 60_000, max: 200 }))) {
    return Response.json({ error: 'Too many tests to this address. Try again in an hour.' }, { status: 429 })
  }

  const baseUrl = await getBaseUrl()
  const message = sample.build(lang, { baseUrl, qrSrc: `cid:${QR_CONTENT_ID}` })
  const result = await sendTransactionalEmail({
    to,
    // Numbered: several emails share a subject, and mail apps would merge them.
    subject: `[${lang === 'bg' ? 'Тест' : 'Test'} ${at + 1}/${samples.length}] ${message.subject}`,
    html: await renderEmailMessage(message, lang, baseUrl),
    template: TEMPLATE,
    meta: { email: id, lang },
    attachments: message.qrSrc === undefined ? undefined : [{
      filename: 'ticket-qr.png',
      content: (await QRCode.toBuffer('SAMPLE-NOT-A-TICKET', { width: 320, margin: 2 })).toString('base64'),
      contentId: QR_CONTENT_ID,
    }],
  })
  if (!result.sent) return Response.json({ error: 'The email was not sent' }, { status: 502 })
  return Response.json({ success: true, stop: (result.usedToday ?? 0) >= STOP_AT })
}
