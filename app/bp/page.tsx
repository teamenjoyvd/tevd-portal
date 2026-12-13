import type { Metadata } from 'next'
import { createServiceClient } from '@/lib/supabase/service'
import { getTicketFlow } from '@/lib/server/tickets/flow'
import { heldAdmissions } from '@/lib/server/tickets/held'
import { bpFill, bpSeriesKey, bpTaken, resolveBpSession } from '@/lib/server/bp/session'
import { getLangFromCookies } from '@/lib/utils/lang-cookie'
import { formatDateTime } from '@/lib/format'
import { t } from '@/lib/i18n'
import { BuyShell } from '@/app/events/[eventId]/buy/components/BuyShell'
import { Message, TicketJoinCard } from '@/app/events/[eventId]/components/TicketJoinCard'
import { TicketRegisterForm } from '@/app/events/[eventId]/register/components/TicketRegisterForm'
import { loadMember } from '@/app/events/[eventId]/register/components/TicketRegister'
import { ShareVisitBeacon } from '@/app/events/[eventId]/register/components/ShareVisitBeacon'
import { BP_CODE } from '@/lib/server/bp/links'
import { BpFillBadge } from './components/BpFillBadge'
import { BpJourney } from './components/BpJourney'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Business Preview' }

type Props = { searchParams: Promise<{ series?: string; s?: string }> }

/**
 * ADR-024 (2612-DEV-1026): one permanent public link. It opens the current
 * Monday session until it ends, then the next one; a cancelled Monday is
 * skipped. Registration is online and free; capacity shows as three states.
 */
export default async function BpPage({ searchParams }: Props) {
  const { series, s } = await searchParams
  // 2612-DEV-1027: a member's personal link, /bp?s=<code>. Anything else is ignored.
  const code = typeof s === 'string' && BP_CODE.test(s) ? s : null
  const beacon = code === null ? null : <ShareVisitBeacon bp={code} />
  const supabase = createServiceClient()
  const lang = await getLangFromCookies()
  const brand = t('event.join.brandName', lang)
  const session = await resolveBpSession(supabase, bpSeriesKey(series))
  const flow = session === null ? null : await getTicketFlow(supabase, session.id)

  if (session === null || flow === null || flow.kind !== 'free') {
    return (
      <BuyShell brand={brand} title={t('tickets.bp.title', lang)}>
        {beacon}
        <BpJourney eventId={null} code={code} />
        <p data-testid="bp-none" className="text-sm" style={{ color: 'var(--text-primary)' }}>{t('tickets.bp.none', lang)}</p>
      </BuyShell>
    )
  }

  const fill = bpFill(await bpTaken(supabase, session.id), session.online_capacity)
  const [held, member] = await Promise.all([heldAdmissions(supabase, session.id), loadMember(supabase)])
  return (
    <BuyShell brand={brand} title={session.title} subtitle={formatDateTime(session.start_time)}>
      {beacon}
      <BpJourney eventId={session.id} code={code} />
      <BpFillBadge fill={fill} lang={lang} />
      {fill === 'full' ? (
        <Message alert text={t('tickets.bp.fullText', lang)} />
      ) : (
        <TicketRegisterForm eventId={session.id} lang={lang} member={member} heldIds={held.map((h) => h.id)}
          share={null} modes={['online']} bp={{ series: series ?? null, code }} />
      )}
      {fill !== 'full' && (
        <p data-testid="bp-device-note" className="text-xs mt-3" style={{ color: 'var(--text-secondary)' }}>{t('tickets.bp.deviceNote', lang)}</p>
      )}
      {held.length > 0 && (
        <div data-bp-join className="space-y-4 mt-6 pt-6" style={{ borderTop: '1px solid var(--border-default)' }}>
          {held.map((h) => <TicketJoinCard key={h.id} admissionId={h.id} name={h.name} lang={lang} held />)}
        </div>
      )}
    </BuyShell>
  )
}
