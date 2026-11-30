import { Webhook } from 'svix'
import { createServiceClient } from '@/lib/supabase/service'

// Resend delivery events (ADR-022 stage 3, "email received"). Signed with svix,
// one endpoint and secret per environment. Opens and clicks are not tracked:
// link rewriting would break join links, and opens are unreliable.

type ResendEvent = { type?: unknown; created_at?: unknown; data?: { email_id?: unknown } }

const COLUMN: Record<string, 'delivered_at' | 'bounced_at'> = {
  'email.delivered': 'delivered_at',
  'email.bounced': 'bounced_at',
  // A complaint means the address must not get more mail: same exit as a bounce.
  'email.complained': 'bounced_at',
}

const at = (value: unknown): string => {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN
  return new Date(Number.isNaN(ms) ? Date.now() : ms).toISOString()
}

export async function POST(req: Request) {
  const secret = process.env.RESEND_WEBHOOK_SECRET
  if (!secret) return Response.json({ error: 'Missing RESEND_WEBHOOK_SECRET' }, { status: 500 })

  const id = req.headers.get('svix-id')
  const timestamp = req.headers.get('svix-timestamp')
  const signature = req.headers.get('svix-signature')
  if (!id || !timestamp || !signature) return Response.json({ error: 'Missing svix headers' }, { status: 400 })

  // Verified over the raw body: re-serialised JSON need not match what was signed.
  const body = await req.text()
  let evt: ResendEvent
  try {
    evt = new Webhook(secret).verify(body, { 'svix-id': id, 'svix-timestamp': timestamp, 'svix-signature': signature }) as ResendEvent
  } catch {
    return Response.json({ error: 'Invalid webhook signature' }, { status: 401 })
  }

  const column = typeof evt.type === 'string' ? COLUMN[evt.type] : undefined
  const emailId = evt.data?.email_id
  if (column === undefined || typeof emailId !== 'string' || emailId === '') return Response.json({ received: true })

  // First event wins, so a retried or repeated delivery keeps the first time.
  // An id we never logged (another app on the account, a test send) matches no row.
  const { error } = await createServiceClient()
    .from('notification_delivery_log')
    .update({ [column]: at(evt.created_at) })
    .eq('resend_id', emailId)
    .is(column, null)
  if (error) {
    console.error('[webhooks/resend] update failed', error.code ?? 'error')
    // A 5xx makes Resend retry, which is what we want for a transient failure.
    return Response.json({ error: 'Update failed' }, { status: 500 })
  }
  return Response.json({ received: true })
}
