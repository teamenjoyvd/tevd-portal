import Link from 'next/link'
import type { createServiceClient } from '@/lib/supabase/service'
import { onlineWindow, windowOpens, type TicketFlow } from '@/lib/server/tickets/flow'
import { findJoinable, heldAdmissions, memberPlaces } from '@/lib/server/tickets/held'
import { formatDateTime } from '@/lib/format'
import { t } from '@/lib/i18n'
import { shareQuery } from '@/lib/server/tickets/share'
import { BuyShell } from '../../buy/components/BuyShell'
import { TicketJoinCard } from '../../components/TicketJoinCard'
import { CodeJoinForm, LostCodeForm } from './CodeJoinForm'
import { MyPlace } from './MyPlace'
import { maskEmail, type Exit, type Stage } from '@/lib/journey'

type Props = { supabase: ReturnType<typeof createServiceClient>; flow: TicketFlow; admissionId: string | undefined; lang: 'en' | 'bg'; share: string | null }

const linkClass = 'block text-sm font-semibold underline'
const text = { color: 'var(--text-primary)' }

/** The join page of a ticketed event. */
export async function TicketJoin({ supabase, flow, admissionId, lang, share }: Props) {
  const { event } = flow
  const opens = onlineWindow(event)
  const [held, linked, own] = await Promise.all([
    heldAdmissions(supabase, event.id),
    admissionId === undefined ? null : findJoinable(supabase, event.id, admissionId),
    memberPlaces(supabase, event.id),
  ])
  const heldIds = held.map((h) => h.id)
  // A member's own place counts as theirs here, wherever it was claimed.
  const journey = await myJourney(supabase, event, [...new Set([...heldIds, ...own.map((p) => p.id)])])
  // One keyed list, so a card keeps its state when pressing Join claims it.
  const places = [...(linked === null ? [] : [linked]), ...held, ...own].filter(
    (p, i, all) => all.findIndex((q) => q.id === p.id) === i,
  )
  const blocked = event.cancelled ? t('tickets.err.cancelled', lang) : opens === 'over' ? t('tickets.code.over', lang) : null

  return (
    <BuyShell brand={t('event.join.brandName', lang)} title={event.title} subtitle={formatDateTime(event.start_time)}>
      {blocked !== null ? (
        <p className="text-sm" style={text}>{blocked}</p>
      ) : (
        <div className="space-y-6">
          {admissionId !== undefined && linked === null && (
            <p className="text-sm" role="alert" style={{ color: 'var(--status-alert-fg)' }}>{t('tickets.join.invalidLink', lang)}</p>
          )}
          {places.map((p) => {
            const mine = journey.get(p.id)
            return (
              <div key={p.id} className="space-y-3">
                <TicketJoinCard admissionId={p.id} name={p.name} lang={lang} held={heldIds.includes(p.id)} />
                {mine !== undefined && (
                  <MyPlace admissionId={p.id} lang={lang} stage={mine.stage} exit={mine.exit}
                    email={mine.email} canFixEmail={mine.canFixEmail} />
                )}
              </div>
            )
          })}
          {flow.kind === 'free' && (
            <Link href={`/events/${event.id}/register${shareQuery(share)}`} className={linkClass} style={text}>{t('tickets.register.submit', lang)}</Link>
          )}
          {flow.kind === 'closed' && <p className="text-sm" style={text}>{t('tickets.code.notOpen', lang)}</p>}
          {flow.kind === 'code' && (
            <div>
              {opens === 'before' ? (
                <p className="text-sm" style={text}>
                  {t('tickets.code.opens', lang).replace('{{time}}', formatDateTime(windowOpens(event.start_time)))}
                </p>
              ) : linked !== null ? (
                <details>
                  <summary className="text-sm cursor-pointer" style={text}>{t('tickets.join.otherPerson', lang)}</summary>
                  <div className="mt-4"><CodeJoinForm eventId={event.id} lang={lang} heldIds={heldIds} /></div>
                </details>
              ) : (
                <CodeJoinForm eventId={event.id} lang={lang} heldIds={heldIds} />
              )}
              <LostCodeForm lang={lang} />
            </div>
          )}
          {flow.selling && (
            <Link href={`/events/${event.id}/buy${shareQuery(share)}`} className={linkClass} style={text}>{t('tickets.code.buy', lang)}</Link>
          )}
        </div>
      )}
    </BuyShell>
  )
}

/** Each held place's own journey row: stage, exit and a masked address. */
async function myJourney(supabase: Props['supabase'], event: { id: string; start_time: string }, ids: string[]) {
  const out = new Map<string, { stage: Stage; exit: Exit | null; email: string | null; canFixEmail: boolean }>()
  // Correcting the address re-registers in Zoom, which only makes sense before the start.
  const beforeStart = Date.now() < Date.parse(event.start_time)
  if (ids.length === 0) return out
  const { data, error } = await supabase.rpc('journey_rows', { p_event_id: event.id })
  if (error) {
    console.error('[join] journey_rows', error.code)
    return out
  }
  for (const r of data ?? []) {
    if (r.source !== 'admission' || !ids.includes(r.id)) continue
    out.set(r.id, {
      stage: r.stage as Stage,
      exit: (r.exit ?? null) as Exit | null,
      email: r.email ? maskEmail(r.email) : null,
      canFixEmail: beforeStart && r.mode === 'online',
    })
  }
  return out
}
