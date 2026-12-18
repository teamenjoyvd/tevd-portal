import type { Metadata } from 'next'
import Image from 'next/image'
import Link from 'next/link'
import QRCode from 'qrcode'
import { createServiceClient } from '@/lib/supabase/service'
import { getStripe, isStripeConfigured } from '@/lib/server/stripe/client'
import { fulfillOrder, type FulfilResult } from '@/lib/server/tickets/fulfill'
import type { TicketPass } from '@/lib/server/tickets/passes'
import { sendPassEmail } from '@/lib/server/tickets/pass-email'
import { getSale, isDoorOpen } from '@/lib/server/tickets/sales'
import { formatDate, formatDateTime } from '@/lib/format'
import { t, type Lang } from '@/lib/i18n'
import { getLangFromCookies } from '@/lib/utils/lang-cookie'
import { holdsPlaceOf } from '@/lib/server/tickets/held'
import { BuyShell } from '../components/BuyShell'
import { JoinWithTicket } from '../../join/components/CodeJoinForm'

// The session id in this URL shows the pass: keep it out of other sites' logs.
export const metadata: Metadata = { referrer: 'no-referrer', robots: { index: false } }

type Props = { params: Promise<{ eventId: string }>; searchParams: Promise<{ session_id?: string }> }

async function load(sessionId: string | undefined): Promise<FulfilResult | { status: 'error' }> {
  if (!isStripeConfigured() || sessionId === undefined || !/^cs_[A-Za-z0-9_]{10,200}$/.test(sessionId)) {
    return { status: 'not_found' }
  }
  const supabase = createServiceClient()
  try {
    return await fulfillOrder({ supabase, stripe: getStripe(), sendEmail: (id, eventId) => sendPassEmail(supabase, id, eventId) }, sessionId)
  } catch (err) {
    console.error('[buy/return]', err instanceof Error ? err.name : 'error')
    return { status: 'error' }
  }
}

/** Unnamed tickets are held by the buyer, whose pass is the first. */
function ticketLine(p: TicketPass, buyer: TicketPass, lang: Lang): string {
  const n = String(p.order_seq)
  if (p.id === buyer.id) return t('tickets.return.ticketYours', lang).replace('{{n}}', n)
  if (p.holder_email.toLowerCase() === buyer.holder_email.toLowerCase()) return t('tickets.return.ticketUnnamed', lang).replace('{{n}}', n)
  return t('tickets.return.ticketNamed', lang).replace('{{n}}', n).replace('{{name}}', p.holder_name).replace('{{email}}', p.holder_email)
}

export default async function BuyReturnPage({ params, searchParams }: Props) {
  const { eventId } = await params
  const { session_id } = await searchParams
  const [lang, result] = await Promise.all([getLangFromCookies(), load(session_id)])
  const brand = t('event.join.brandName', lang)

  if (result.status !== 'fulfilled') {
    const pending = result.status === 'error' || result.status === 'mismatch'
    return (
      <BuyShell brand={brand} title={t(pending ? 'tickets.return.pendingTitle' : 'tickets.return.unpaidTitle', lang)}>
        <p className="text-sm mb-4" style={{ color: 'var(--text-secondary)' }}>
          {t(pending ? 'tickets.return.pending' : 'tickets.return.unpaid', lang)}
        </p>
        {!pending && (
          <Link href={`/events/${eventId}/buy`} className="text-sm font-semibold underline" style={{ color: 'var(--text-primary)' }}>
            {t('tickets.return.back', lang)}
          </Link>
        )}
      </BuyShell>
    )
  }

  const { pass } = result
  const supabase = createServiceClient()
  const sale = result.eventId === null ? null : await getSale(supabase, result.eventId)
  // 2612-DEV-1078: a single bought for the room has its place kept; it is used at the door, not online.
  const room = pass.hold_mode === 'in_person' && !result.doorAdmitted && pass.status === 'active'
  const canJoin = sale !== null && !room && !result.doorAdmitted && pass.status === 'active'
    && sale.event.tickets_cancelled_at === null && !sale.event.cancelled_at && !sale.onlineOver && isDoorOpen(sale.event)
  // Another day: say so, instead of showing a code with nothing to do with it.
  const joinLater = sale !== null && !room && !result.doorAdmitted && pass.status === 'active'
    && sale.event.tickets_cancelled_at === null && !sale.event.cancelled_at && !sale.onlineOver && !isDoorOpen(sale.event)
  const held = canJoin && (await holdsPlaceOf(supabase, sale.event.id, pass.id))
  const qr = await QRCode.toDataURL(pass.qr_token, { width: 480, margin: 2 })

  return (
    <BuyShell brand={brand} title={t('tickets.return.title', lang)}>
      <div className="space-y-4">
        {pass.status === 'void' && (
          <p className="text-sm" role="alert" style={{ color: 'var(--status-alert-fg)' }}>{t('tickets.return.void', lang)}</p>
        )}
        {result.doorAdmitted && <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{t('tickets.return.doorIn', lang)}</p>}
        {result.doorError !== null && (
          <p className="text-sm" role="alert" style={{ color: 'var(--status-alert-fg)' }}>{t('tickets.return.doorFailed', lang)}</p>
        )}
        {canJoin && (
          <JoinWithTicket eventId={sale.event.id} lang={lang} code={pass.unlock_code} held={held} />
        )}
        {room && sale !== null && (
          <p className="text-sm" data-testid="return-room" style={{ color: 'var(--text-primary)' }}>
            {t('tickets.return.roomHeld', lang).replace('{{when}}', formatDateTime(sale.event.start_time))}
          </p>
        )}
        {joinLater && (
          <p className="text-sm" style={{ color: 'var(--text-primary)' }}>
            {t('tickets.return.joinLater', lang).replace('{{when}}', formatDateTime(sale.event.start_time))}
          </p>
        )}
        <p className="font-mono text-2xl font-semibold tracking-widest text-center" style={{ color: 'var(--text-primary)' }}>{pass.unlock_code}</p>
        <Image src={qr} alt={t('tickets.return.qrAlt', lang)} width={240} height={240} unoptimized className="mx-auto" />
        <p className="text-sm text-center" style={{ color: 'var(--text-secondary)' }}>
          {t('admin.tickets.comp.entries', lang)}: {pass.entries_total} · {t('admin.tickets.comp.expires', lang)}: {formatDate(pass.expires_at)}
        </p>
        <p className="text-sm text-center" style={{ color: 'var(--text-secondary)' }}>{t('tickets.return.emailed', lang)}</p>
        {result.passes.length > 1 && (
          <section aria-labelledby="return-tickets" className="space-y-1">
            <h2 id="return-tickets" className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{t('tickets.return.ticketsTitle', lang)}</h2>
            {/* No codes here: each ticket arrives in its own email (2611-DEV-871). */}
            <ul className="text-sm space-y-1" style={{ color: 'var(--text-secondary)' }}>
              {result.passes.map((p) => <li key={p.id} className="break-words">{ticketLine(p, pass, lang)}</li>)}
            </ul>
          </section>
        )}
      </div>
    </BuyShell>
  )
}
