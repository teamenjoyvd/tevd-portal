import * as React from 'react'
import type { createServiceClient } from '@/lib/supabase/service'
import { formatDateTime } from '@/lib/format'
import { sendNotificationEmail } from '@/lib/email/send'
import { renderEmailTemplate } from '@/lib/email/templates/render'
import { AdminAttentionDigestEmail, DIGEST_SUBJECT, type DigestLine } from '@/lib/email/templates/AdminAttentionDigestEmail'
import { getBaseUrl } from '@/lib/utils/base-url'
import { listEventAttention, type EventAttention } from './event-attention'
import { resolveProfileEmail } from '@/lib/server/profile-email'

type ServiceClient = ReturnType<typeof createServiceClient>

export const DIGEST_TEMPLATE = 'admin_attention_digest'

/**
 * 2612-DEV-960: what the admin calendar's Needs attention list holds, as lines
 * for one daily email. Built from the same list, so the email and the page
 * never disagree. Informational items (restored events, estimated minutes)
 * stay on the page only. Empty means nothing to send.
 */
export function digestLines(a: EventAttention, baseUrl: string): DigestLine[] {
  const calendar = `${baseUrl}/admin/calendar`
  const hub = (id: string) => `${calendar}/${id}`
  const lines: DigestLine[] = []
  if (!a.email_tracking_ok) lines.push({ kind: 'tracking_off', url: calendar })
  for (const f of a.failed) {
    lines.push({ kind: 'cancel_unfinished', title: f.title, when: formatDateTime(f.start_time), url: hub(f.id) })
  }
  for (const j of a.journey) {
    lines.push({
      kind: 'event',
      title: j.title,
      when: formatDateTime(j.start_time),
      noEmail: j.no_email,
      zoomFailed: j.zoom_failed,
      openRoles: j.unfilled_roles,
      url: hub(j.id),
    })
  }
  if (a.refunds.length > 0) lines.push({ kind: 'refunds', count: a.refunds.length, url: calendar })
  if (a.zoom.length > 0) lines.push({ kind: 'zoom', count: a.zoom.length, url: calendar })
  return lines
}

/** The admin-attention-digest job: one email per admin with an address (contact or Clerk, 2612-DEV-1004), only when there is something. */
export async function sendAttentionDigest(supabase: ServiceClient, now = new Date()): Promise<{ lines: number; sent: number }> {
  const lines = digestLines(await listEventAttention(supabase, now), await getBaseUrl())
  if (lines.length === 0) return { lines: 0, sent: 0 }

  const { data: admins, error } = await supabase
    .from('profiles')
    .select('id, first_name, contact_email, clerk_id')
    .eq('role', 'admin')
  if (error) throw error

  let sent = 0
  for (const admin of admins ?? []) {
    const to = await resolveProfileEmail(admin)
    if (to === null) continue
    const html = await renderEmailTemplate(React.createElement(AdminAttentionDigestEmail, { name: admin.first_name ?? '', lines }))
    // Fire-and-forget contract: the global switch, this template's toggle and
    // the admin's own preferences all apply inside.
    await sendNotificationEmail({
      to,
      subject: DIGEST_SUBJECT(lines.length),
      html,
      template: DIGEST_TEMPLATE,
      recipientProfileId: admin.id,
      meta: { lines: lines.length },
    })
    sent++
  }
  return { lines: lines.length, sent }
}
