import Link from 'next/link'
import { notFound } from 'next/navigation'
import { currentUser } from '@clerk/nextjs/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getPublishableKey, isStripeConfigured } from '@/lib/server/stripe/client'
import { getSale, isDoorOpen, placesLeft, singleModes } from '@/lib/server/tickets/sales'
import { followingSession } from '@/lib/server/tickets/next-session'
import { formatDateTime } from '@/lib/format'
import { t } from '@/lib/i18n'
import { getLangFromCookies } from '@/lib/utils/lang-cookie'
import { shareQuery } from '@/lib/server/tickets/share'
import { BuyForm } from './components/BuyForm'
import { BuyShell } from './components/BuyShell'

type Props = { params: Promise<{ eventId: string }>; searchParams: Promise<{ door?: string; share?: string }> }

const UUID = /^[0-9a-f-]{36}$/i

export default async function BuyPage({ params, searchParams }: Props) {
  const { eventId } = await params
  const { door: doorParam, share } = await searchParams
  if (!UUID.test(eventId)) notFound()

  const supabase = createServiceClient()
  const [lang, sale, user] = await Promise.all([getLangFromCookies(), getSale(supabase, eventId), currentUser()])
  if (sale === null) notFound()
  const { event } = sale

  const door = doorParam === '1'
  const publishableKey = isStripeConfigured() ? getPublishableKey() : null
  // 2612-DEV-1078: a single is sold only for a mode with a place left. When every
  // mode it could be bought for is full, the evening is sold out, packs included.
  const left = await placesLeft(supabase, event.id)
  const modes = singleModes(sale, left)
  const soldOut = !door && modes.open.length === 0 && modes.full.length > 0
  const products = door || modes.open.length > 0 ? sale.products : sale.products.filter((p) => p.kind !== 'single')
  const blocked =
    // 2611-DEV-825: say why, rather than the generic closed message.
    event.cancelled_at || event.tickets_cancelled_at !== null ? 'tickets.err.cancelled'
    : !sale.salesOpen || publishableKey === null ? 'tickets.buy.closed'
    : door && !isDoorOpen(event) ? 'tickets.buy.doorClosed'
    : door && left.in_person === 0 ? 'tickets.buy.full'
    : soldOut ? 'tickets.buy.soldOut'
    : products.length === 0 ? 'tickets.buy.closed'
    : null
  const next = soldOut && event.series_key !== null ? await followingSession(supabase, event.series_key, event.start_time) : null

  return (
    <BuyShell brand={t('event.join.brandName', lang)} title={event.title} subtitle={formatDateTime(event.start_time)}>
      {blocked !== null || publishableKey === null ? (
        <div className="space-y-4">
          <p className="text-sm" data-testid="buy-blocked" style={{ color: 'var(--text-secondary)' }}>{t(blocked ?? 'tickets.buy.closed', lang)}</p>
          {next !== null && (
            <Link href={`/events/${next.id}/buy${shareQuery(share ?? null)}`} data-testid="buy-next"
              className="block text-sm font-semibold underline" style={{ color: 'var(--text-primary)' }}>
              {t('tickets.buy.nextEvening', lang).replace('{{when}}', formatDateTime(next.start_time))}
            </Link>
          )}
        </div>
      ) : (
        <BuyForm
          eventId={event.id}
          door={door}
          lang={lang}
          onlineOver={sale.onlineOver}
          modes={modes.open}
          fullModes={modes.full}
          left={left}
          products={products.map((p) => ({
            id: p.id,
            kind: p.kind === 'pack' ? 'pack' : 'single',
            priceCents: p.price_cents,
            entries: p.entries,
            validityDays: p.validity_days,
          }))}
          initialName={[user?.firstName, user?.lastName].filter(Boolean).join(' ')}
          initialEmail={user?.primaryEmailAddress?.emailAddress ?? ''}
          publishableKey={publishableKey}
          share={share ?? null}
        />
      )}
      {/* 2612-DEV-992: the register link lands here; someone already holding a ticket goes on to its code. */}
      {!door && (
        <Link href={`/events/${event.id}/join${shareQuery(share ?? null)}`} className="block mt-5 text-sm font-semibold underline"
          style={{ color: 'var(--text-primary)' }}>
          {t('tickets.buy.haveTicket', lang)}
        </Link>
      )}
    </BuyShell>
  )
}
