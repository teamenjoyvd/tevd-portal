import Link from 'next/link'
import type { createServiceClient } from '@/lib/supabase/service'
import { onlineWindow, windowOpens, type TicketFlow } from '@/lib/server/tickets/flow'
import { nextSession } from '@/lib/server/tickets/next-session'
import { findJoinable, heldAdmissions, memberInPersonPlaces, memberPlaces, refundedPlaces } from '@/lib/server/tickets/held'
import { formatDateTime } from '@/lib/format'
import { t } from '@/lib/i18n'
import { shareQuery } from '@/lib/server/tickets/share'
import { BuyShell } from '../../buy/components/BuyShell'
import { TicketJoinCard } from '../../components/TicketJoinCard'
import { CodeJoinForm, LostCodeForm } from './CodeJoinForm'
import { MyPlace } from './MyPlace'
import { InPersonPlace } from './SwitchMode'
import { JoinInterest } from './JoinInterest'
import { interestWindowOpen } from '@/lib/server/tickets/interest'
import { maskEmail, type Exit, type Stage } from '@/lib/journey'

type Props = { supabase: ReturnType<typeof createServiceClient>; flow: TicketFlow; admissionId: string | undefined; lang: 'en' | 'bg'; share: string | null; switched?: boolean }

const linkClass = 'block text-sm font-semibold underline'
const text = { color: 'var(--text-primary)' }
// The primary button of TicketJoinCard, kept here: a server component cannot read a client module's constants.
const buyButtonClass = 'block w-full text-center px-6 py-3 rounded-xl text-sm font-semibold text-on-accent hover:opacity-90 transition-opacity'
const buyButtonStyle = { backgroundColor: 'var(--brand-crimson)', minHeight: 44 }

/** The join page of a ticketed event. */
export async function TicketJoin({ supabase, flow, admissionId, lang, share, switched = false }: Props) {
  const { event } = flow
  const opens = onlineWindow(event)
  const [held, linked, own, seats, refunded] = await Promise.all([
    heldAdmissions(supabase, event.id),
    admissionId === undefined ? null : findJoinable(supabase, event.id, admissionId),
    memberPlaces(supabase, event.id),
    memberInPersonPlaces(supabase, event.id),
    refundedPlaces(supabase, event.id, admissionId),
  ])
  // 2612-DEV-958: moving between online and in person, before the start, when the event offers both.
  const canSwitch = mayStillSwitch(event)
  const heldIds = held.map((h) => h.id)
  // A member's own place counts as theirs here, wherever it was claimed.
  const journey = await myJourney(supabase, event, [...new Set([...heldIds, ...own.map((p) => p.id)])])
  // One keyed list, so a card keeps its state when pressing Join claims it.
  const places = [...(linked === null ? [] : [linked]), ...held, ...own].filter(
    (p, i, all) => all.findIndex((q) => q.id === p.id) === i,
  )
  // 2612-DEV-1051: a refunded ticket's place is named, with nothing to press, and buying comes first again.
  const live = [...places, ...seats].filter((p) => !p.voided)
  const buyFirst = flow.selling && live.length === 0
  // 2607-DEV-593: offered on a held place that came through a share link, from the start to the end.
  const interestOpen = !event.cancelled && interestWindowOpen(event)
  const blocked = event.cancelled ? t('tickets.err.cancelled', lang) : opens === 'over' ? t('tickets.code.over', lang) : null

  // 2612-DEV-1055: a ticket outlives one evening, so an old link leads on to the next one.
  const next = blocked !== null && flow.kind === 'code' && event.seriesKey !== null ? await nextSession(supabase, event.seriesKey) : null

  return (
    <BuyShell brand={t('event.join.brandName', lang)} title={event.title} subtitle={formatDateTime(event.start_time)}>
      {blocked !== null ? (
        <div className="space-y-4">
          <p className="text-sm" style={text}>{blocked}</p>
          {next !== null && (
            <Link href={`/events/${next.id}/join`} className={linkClass} style={text}>
              {t('tickets.code.nextSession', lang).replace('{{when}}', formatDateTime(next.start_time))}
            </Link>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          {switched && <p className="text-sm" role="status" style={text}>{t('tickets.place.switchedInPerson', lang)}</p>}
          {[...places, ...seats, ...refunded].filter((p) => p.voided).map((p) => (
            <div key={p.id} data-testid="void-place" className="space-y-1">
              <p className="text-sm font-semibold break-words" style={text}>{p.name}</p>
              <p className="text-sm" style={{ color: 'var(--status-alert-fg)' }}>{t('tickets.err.void', lang)}</p>
            </div>
          ))}
          {seats.filter((p) => !p.voided).map((p) => (
            <InPersonPlace key={p.id} admissionId={p.id} eventId={event.id} name={p.name} lang={lang} canSwitch={canSwitch} />
          ))}
          {admissionId !== undefined && linked === null && !switched && refunded.every((p) => p.id !== admissionId.toLowerCase()) && (
            <p className="text-sm" role="alert" style={{ color: 'var(--status-alert-fg)' }}>{t('tickets.join.invalidLink', lang)}</p>
          )}
          {places.filter((p) => !p.voided).map((p) => {
            const mine = journey.get(p.id)
            return (
              <div key={p.id} className="space-y-3">
                {/* 2612-DEV-1022: on a free event Join claims nothing on another device, so no "claims this device" hint. */}
                <TicketJoinCard admissionId={p.id} name={p.name} lang={lang} held={heldIds.includes(p.id) || flow.kind === 'free'} />
                {mine !== undefined && (
                  <MyPlace admissionId={p.id} eventId={event.id} lang={lang} stage={mine.stage} exit={mine.exit}
                    email={mine.email} emailed={flow.kind === 'free' || mine.emailed} canFixEmail={mine.canFixEmail} canSwitch={canSwitch && heldIds.includes(p.id)} />
                )}
                {interestOpen && mine?.shared === true && heldIds.includes(p.id) && (
                  <JoinInterest admissionId={p.id} sharerName={mine.sharerName} alreadySent={mine.interested} lang={lang} />
                )}
              </div>
            )
          })}
          {flow.kind === 'free' && (
            <Link href={`/events/${event.id}/register${shareQuery(share)}`} className={linkClass} style={text}>{t('tickets.register.submit', lang)}</Link>
          )}
          {flow.kind === 'closed' && <p className="text-sm" style={text}>{t('tickets.code.notOpen', lang)}</p>}
          {/* 2612-DEV-992: nothing held on this device: buying comes first, the code second. */}
          {buyFirst && (
            <Link href={`/events/${event.id}/buy${shareQuery(share)}`} className={buyButtonClass} style={buyButtonStyle}>
              {t('tickets.code.buy', lang)}
            </Link>
          )}
          {flow.kind === 'code' && (
            <div>
              {buyFirst && <p className="text-sm font-semibold mb-3" style={text}>{t('tickets.code.haveTicket', lang)}</p>}
              {opens === 'before' ? (
                <p className="text-sm" style={text}>
                  {t('tickets.code.opens', lang).replace('{{time}}', formatDateTime(windowOpens(event.start_time)))}
                </p>
              ) : linked !== null && !linked.voided ? (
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
          {flow.selling && !buyFirst && (
            <Link href={`/events/${event.id}/buy${shareQuery(share)}`} className={linkClass} style={text}>{t('tickets.code.buy', lang)}</Link>
          )}
        </div>
      )}
    </BuyShell>
  )
}

/** Each held place's own journey row: stage, exit and a masked address. */
async function myJourney(supabase: Props['supabase'], event: { id: string; start_time: string }, ids: string[]) {
  const out = new Map<string, {
    stage: Stage; exit: Exit | null; email: string | null; emailed: boolean; canFixEmail: boolean
    shared: boolean; sharerName: string | null; interested: boolean
  }>()
  // Correcting the address re-registers in Zoom, which only makes sense before the start.
  const beforeStart = Date.now() < Date.parse(event.start_time)
  if (ids.length === 0) return out
  const { data, error } = await supabase.rpc('journey_rows', { p_event_id: event.id })
  if (error) {
    console.error('[join] journey_rows', error.code)
    return out
  }
  const { data: links, error: linksError } = await supabase
    .from('notification_delivery_log')
    .select('admission_id')
    .in('admission_id', ids)
    .eq('template', 'ticket_link')
    .eq('status', 'sent')
  if (linksError) console.error('[join] sent links', linksError.code)
  const emailed = new Set((links ?? []).map((l) => l.admission_id))
  for (const r of data ?? []) {
    if (r.source !== 'admission' || !ids.includes(r.id)) continue
    out.set(r.id, {
      stage: r.stage as Stage,
      exit: (r.exit ?? null) as Exit | null,
      email: r.email ? maskEmail(r.email) : null,
      emailed: emailed.has(r.id),
      canFixEmail: beforeStart && r.mode === 'online',
      shared: r.share_link_id !== null,
      sharerName: r.sharer_name ?? null,
      interested: r.join_interest_at !== null,
    })
  }
  return out
}

/** 2612-DEV-958: the event offers both modes and has not started; the database checks again. */
function mayStillSwitch(event: TicketFlow['event'], now = Date.now()) {
  return now < Date.parse(event.start_time) && !event.cancelled && event.modes.length === 2
}
