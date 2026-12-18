'use client'

import { useMemo, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { apiClient } from '@/lib/apiClient'
import { useLanguage } from '@/lib/hooks/useLanguage'
import type { TranslationKey } from '@/lib/i18n'
import { formatCurrency, formatDateTime } from '@/lib/format'
import { sofiaDateKey } from '@/lib/calendar-dates'
import type { EventStat } from '@/lib/stats'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { StagePill } from '@/components/journey/StagePill'
import { JourneyFunnel } from '@/components/journey/JourneyFunnel'
import { journeyFunnel } from '@/lib/journey'
import { TicketAction } from '@/components/tickets/TicketAction'
import type { EventRegistration } from '@/app/(dashboard)/calendar/components/popup/types'

type Filter = 'all' | 'online' | 'in_person' | 'attention'
const FILTERS: Filter[] = ['all', 'online', 'in_person', 'attention']
const ATTENTION = new Set(['zoom_pending', 'zoom_failed', 'no_email'])

function matches(r: EventRegistration, f: Filter, q: string): boolean {
  if (q && !`${r.registrant} ${r.email ?? ''} ${r.sharer_name ?? ''}`.toLowerCase().includes(q)) return false
  if (f === 'online') return r.mode === 'online'
  if (f === 'in_person') return r.mode === 'in_person'
  if (f === 'attention') return r.exit !== null && ATTENTION.has(r.exit)
  return true
}

const live = (r: EventRegistration) => r.exit !== 'cancelled' && r.exit !== 'revoked'

/** The event's people, shared by Overview and People: one request (ADR-022). */
function useHub(eventId: string) {
  const queryKey = ['event-registrations', eventId] as const
  const query = useQuery<{ registrations: EventRegistration[] }>({
    queryKey,
    queryFn: () => apiClient(`/api/events/${eventId}/registrations`),
  })
  const rows = useMemo(() => query.data?.registrations ?? [], [query.data])
  const counts = useMemo(() => {
    const active = rows.filter(live)
    return {
      online: active.filter((r) => r.mode === 'online').length,
      in_person: active.filter((r) => r.mode === 'in_person').length,
      meeting: active.filter((r) => r.stage === 'in_meeting' || r.stage === 'participated').length,
      attention: rows.filter((r) => matches(r, 'attention', '')).length,
      all: rows.length,
    }
  }, [rows])
  return { queryKey, rows, counts, isLoading: query.isLoading, isError: query.isError }
}

function HubState({ isLoading, isError }: { isLoading: boolean; isError: boolean }) {
  const { t } = useLanguage()
  if (isLoading) {
    return <div className="h-40 rounded-container animate-pulse" style={{ backgroundColor: 'var(--skeleton-base)' }} />
  }
  if (isError) {
    return <p className="text-sm" style={{ color: 'var(--status-alert-fg)' }}>{t('cal.reg.error')}</p>
  }
  return null
}

type OverviewProps = {
  eventId: string
  startTime: string
  onlineCapacity: number | null
  inPersonCapacity: number | null
  /** Unique visitors over the event's invite links; null when it has none. */
  linkVisitors: number | null
  /** Actions for this event (cancel its tickets, open the door), drawn under the numbers. */
  actions?: ReactNode
}

/**
 * The event page's Overview tab (2612-DEV-1076): places taken, the event's
 * numbers from the statistics, and the invite funnel. Reads the same
 * event_journey rows as People and the calendar popup, so they never disagree.
 */
export function EventOverview({ eventId, startTime, onlineCapacity, inPersonCapacity, linkVisitors, actions }: OverviewProps) {
  const { t } = useLanguage()
  const { rows, counts, isLoading, isError } = useHub(eventId)

  // The invite funnel: only people who came through a link, led by the links' visitors.
  const linkBars = useMemo(
    () => (linkVisitors === null ? null : journeyFunnel(rows.filter((r) => r.share_link_id !== null), linkVisitors)),
    [rows, linkVisitors],
  )

  if (isLoading || isError) return <HubState isLoading={isLoading} isError={isError} />

  return (
    <section className="space-y-4" aria-label={t('admin.event.tab.overview')}>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        <Stat label={t('cal.reg.filter.online')} value={counts.online} of={onlineCapacity} />
        <Stat label={t('cal.reg.filter.in_person')} value={counts.in_person} of={inPersonCapacity} />
        <Stat label={t('cal.reg.stage.in_meeting')} value={counts.meeting} />
        <Stat label={t('cal.reg.filter.attention')} value={counts.attention} alert={counts.attention > 0} />
      </div>

      <EventNumbers eventId={eventId} startTime={startTime} />

      {linkBars && (
        <div className="rounded-container border p-3 space-y-2" style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-card)' }} data-testid="hub-funnel">
          <p className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>{t('cal.reg.funnel.title')}</p>
          <JourneyFunnel bars={linkBars} bordered={false} />
        </div>
      )}

      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </section>
  )
}

/**
 * The event's row of the statistics (2612-DEV-940), asked for its own day so
 * the totals match the Statistics page exactly.
 */
function EventNumbers({ eventId, startTime }: { eventId: string; startTime: string }) {
  const { t } = useLanguage()
  const day = sofiaDateKey(startTime)
  const { data } = useQuery<{ events: EventStat[] }>({
    queryKey: ['admin-stats', day, day],
    queryFn: () => apiClient(`/api/admin/stats?from=${day}&to=${day}`),
  })
  const row = data?.events.find((e) => e.event_id === eventId)
  if (!row) return null
  const finished = row.no_show !== null
  return (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-2" data-testid="hub-numbers">
      <Stat label={t('admin.stats.col.registered')} value={row.registered} />
      <Stat label={t('admin.stats.col.participated')} value={row.participated} />
      {finished && <Stat label={t('admin.stats.col.noShow')} value={row.no_show ?? 0} />}
      <Text label={t('admin.stats.col.revenue')} value={formatCurrency(row.revenue_cents / 100)} />
    </div>
  )
}

/**
 * The event page's People tab (2612-DEV-1076): exports, search, filters and
 * the list, each person opening their journey with any ticket actions.
 */
export function EventPeople({ eventId, zoomLinked, children }: { eventId: string; zoomLinked: boolean; children?: ReactNode }) {
  const { t } = useLanguage()
  const { queryKey, rows, counts, isLoading, isError } = useHub(eventId)
  const [filter, setFilter] = useState<Filter>('all')
  const [q, setQ] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)

  const needle = q.trim().toLowerCase()
  const shown = rows.filter((r) => matches(r, filter, needle))
  const open = rows.find((r) => `${r.source}-${r.id}` === openId) ?? null

  if (isLoading || isError) return <HubState isLoading={isLoading} isError={isError} />

  return (
    <section className="space-y-4" aria-label={t('cal.tab.registrations')}>
      <div className="flex flex-wrap items-center gap-1.5" data-testid="hub-export">
        <span className="text-xs font-semibold mr-1" style={{ color: 'var(--text-secondary)' }}>{t('admin.hub.export.title')}</span>
        {(['people', 'sharers', ...(zoomLinked ? ['unmatched'] : [])] as const).map((sheet) => (
          <a
            key={sheet}
            href={`/api/admin/calendar/${eventId}/export?sheet=${sheet}`}
            download
            className="inline-flex items-center rounded-xl px-3 text-xs font-semibold border"
            style={{ minHeight: 40, borderColor: 'var(--border-default)', color: 'var(--text-primary)', backgroundColor: 'var(--bg-card)' }}
          >
            {t(`admin.hub.export.${sheet}` as TranslationKey)}
          </a>
        ))}
      </div>

      <div className="flex flex-col md:flex-row md:items-center gap-2">
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('admin.hub.search')}
          aria-label={t('admin.hub.search')}
          className="w-full md:w-64 border rounded-xl px-3 py-2.5 text-base sm:text-sm"
          style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)', backgroundColor: 'var(--bg-card)' }}
        />
        <div className="flex gap-1.5 overflow-x-auto" role="group">
          {FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={filter === f}
              onClick={() => setFilter(f)}
              className={`flex-shrink-0 rounded-xl px-3 text-xs font-semibold border ${filter === f ? 'text-on-accent' : ''}`}
              style={{
                minHeight: 40,
                borderColor: filter === f ? 'var(--brand-forest)' : 'var(--border-default)',
                backgroundColor: filter === f ? 'var(--brand-forest)' : 'var(--bg-card)',
                ...(filter === f ? {} : { color: f === 'attention' ? 'var(--status-alert-fg)' : 'var(--text-primary)' }),
              }}
            >
              {t(`cal.reg.filter.${f}` as TranslationKey)} {f === 'all' ? counts.all : f === 'attention' ? counts.attention : counts[f]}
            </button>
          ))}
        </div>
      </div>

      {shown.length === 0 ? (
        <p className="text-sm py-6 text-center" style={{ color: 'var(--text-secondary)' }}>
          {rows.length === 0 ? t('cal.reg.empty') : t('cal.reg.filter.none')}
        </p>
      ) : (
        <>
          {/* Phone: one card per person. */}
          <div className="md:hidden space-y-2">
            {shown.map((r) => (
              <button
                key={`${r.source}-${r.id}`}
                type="button"
                onClick={() => setOpenId(`${r.source}-${r.id}`)}
                data-testid="hub-row"
                className="w-full text-left rounded-container p-3 flex items-start justify-between gap-2"
                style={{ backgroundColor: 'var(--bg-card-raised)', border: '1px solid var(--border-default)', minHeight: 44 }}
              >
                <div className="min-w-0">
                  <p className="text-sm font-semibold truncate" style={{ color: 'var(--text-primary)' }}>{r.registrant}</p>
                  <p className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
                    {r.mode !== null ? t(`cal.reg.mode.${r.mode}` as TranslationKey) : ''}
                    {r.sharer_name ? ` · ${t('profile.invites.via')} ${r.sharer_name}` : ''}
                  </p>
                </div>
                <StagePill stage={r.stage} exit={r.exit} className="flex-shrink-0" />
              </button>
            ))}
          </div>

          {/* Wider: a table (ADR layout rule: 5+ columns). */}
          <div className="hidden md:block overflow-x-auto rounded-container border" style={{ borderColor: 'var(--border-default)' }}>
            <table className="w-full text-sm">
              <thead>
                <tr style={{ backgroundColor: 'var(--bg-card-raised)' }}>
                  {(['admin.hub.col.name', 'admin.hub.col.mode', 'admin.hub.col.stage', 'admin.hub.col.via', 'admin.hub.col.registered'] as TranslationKey[]).map((k) => (
                    <th key={k} className="text-left px-3 py-2 text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>{t(k)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr
                    key={`${r.source}-${r.id}`}
                    data-testid="hub-row"
                    style={{ borderTop: '1px solid var(--border-default)' }}
                  >
                    <td className="px-3 py-2">
                      <button type="button" className="text-left" onClick={() => setOpenId(`${r.source}-${r.id}`)}>
                        <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>{r.registrant}</span>
                        {r.email && <span className="block text-xs" style={{ color: 'var(--text-secondary)' }}>{r.email}</span>}
                      </button>
                    </td>
                    <td className="px-3 py-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
                      {r.mode !== null ? t(`cal.reg.mode.${r.mode}` as TranslationKey) : '—'}
                    </td>
                    <td className="px-3 py-2"><StagePill stage={r.stage} exit={r.exit} /></td>
                    <td className="px-3 py-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
                      {r.sharer_name ?? (r.is_member ? t('cal.reg.member') : t('profile.invites.direct'))}
                    </td>
                    <td className="px-3 py-2 text-xs" style={{ color: 'var(--text-secondary)' }}>{formatDateTime(r.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <Sheet open={open !== null} onOpenChange={(o) => { if (!o) setOpenId(null) }}>
        <SheetContent side="right" aria-describedby="hub-person-desc" className="w-full sm:max-w-md overflow-y-auto">
          {open !== null && <PersonJourney r={open} queryKey={queryKey} />}
        </SheetContent>
      </Sheet>
      {children}
    </section>
  )
}

function Text({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-container border p-3" style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-card-raised)' }}>
      <p className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>{label}</p>
      <p className="text-xl font-semibold" style={{ color: 'var(--text-primary)' }}>{value}</p>
    </div>
  )
}

function Stat({ label, value, of, alert = false }: { label: string; value: number; of?: number | null; alert?: boolean }) {
  return (
    <div className="rounded-container border p-3" style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-card-raised)' }}>
      <p className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: alert ? 'var(--status-alert-fg)' : 'var(--text-secondary)' }}>{label}</p>
      <p className="text-xl font-semibold" style={{ color: 'var(--text-primary)' }}>
        {value}
        {of !== undefined && of !== null && <span className="text-sm font-normal" style={{ color: 'var(--text-secondary)' }}> / {of}</span>}
      </p>
    </div>
  )
}

/** One person's journey: each signal and when it arrived. */
function PersonJourney({ r, queryKey }: { r: EventRegistration; queryKey: readonly unknown[] }) {
  const { t } = useLanguage()
  const steps: { key: TranslationKey; at: string | null; extra?: string }[] = [
    { key: 'cal.reg.stage.registered', at: r.created_at },
    { key: 'admin.hub.step.sent', at: r.email_sent_at },
    { key: 'cal.reg.stage.email_received', at: r.email_delivered_at },
    ...(r.email_bounced_at ? [{ key: 'admin.hub.step.bounced' as TranslationKey, at: r.email_bounced_at }] : []),
    { key: 'cal.reg.stage.clicked', at: r.join_clicked_at },
    { key: 'cal.reg.stage.in_meeting', at: r.attended_at },
    ...(r.mode === 'online'
      ? [{
          key: 'cal.reg.stage.participated' as TranslationKey,
          at: r.stage === 'participated' ? r.left_at ?? r.attended_at : null,
          extra: r.participated_minutes !== null
            ? `${r.participated_minutes} ${t('admin.hub.minutes')}${r.participation_source !== null ? ` · ${t(r.participation_source === 'report' ? 'admin.hub.minutesReport' : 'admin.hub.minutesEstimated')}` : ''}`
            : undefined,
        }]
      : []),
    ...(r.join_interest_at ? [{ key: 'admin.hub.step.interested' as TranslationKey, at: r.join_interest_at }] : []),
  ]
  const ticket = r.source === 'admission' && r.exit !== 'cancelled'
  const path = (action: string) => `admissions/${r.id}/${action}`

  return (
    <div className="space-y-5 pb-6">
      <SheetHeader>
        <SheetTitle>{r.registrant}</SheetTitle>
        <SheetDescription id="hub-person-desc">
          {[r.email, r.sharer_name ? `${t('profile.invites.via')} ${r.sharer_name}` : null, r.mode !== null ? t(`cal.reg.mode.${r.mode}` as TranslationKey) : null]
            .filter(Boolean).join(' · ')}
        </SheetDescription>
      </SheetHeader>
      <div className="px-4 space-y-4">
        <StagePill stage={r.stage} exit={r.exit} />
        <ol className="space-y-2">
          {steps.map((s) => (
            <li key={s.key} className="flex items-start gap-3">
              <span
                aria-hidden
                className="mt-1 h-2.5 w-2.5 rounded-full flex-shrink-0"
                style={{ backgroundColor: s.at ? 'var(--status-success-fg)' : 'var(--border-default)' }}
              />
              <div className="min-w-0">
                <p className="text-sm" style={{ color: s.at ? 'var(--text-primary)' : 'var(--text-secondary)' }}>{t(s.key)}</p>
                <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  {s.at ? formatDateTime(s.at) : t('admin.hub.step.notYet')}
                  {s.extra ? ` · ${s.extra}` : ''}
                </p>
              </div>
            </li>
          ))}
        </ol>
        {ticket && (
          <div className="flex flex-wrap gap-2">
            {r.exit === 'waitlisted' && (
              <TicketAction invalidate={queryKey} spec={{ path: path('admit'), label: 'admin.tickets.admit' }} />
            )}
            {(r.exit === 'zoom_pending' || r.exit === 'zoom_failed') && (
              <TicketAction invalidate={queryKey} spec={{ path: path('retry'), label: 'admin.tickets.retry' }} />
            )}
            {r.pass_id !== null && (
              <TicketAction invalidate={queryKey} spec={{ path: `passes/${r.pass_id}/resend`, label: 'admin.tickets.resend' }} />
            )}
            {r.pass_id !== null && (
              <TicketAction invalidate={queryKey} spec={{
                path: r.mode === 'online' ? path('email') : `passes/${r.pass_id}/email`, label: 'admin.tickets.email',
                input: { label: 'admin.tickets.email.label', type: 'email', body: (v) => ({ email: v.trim() }) },
              }} />
            )}
            <TicketAction invalidate={queryKey} spec={{ path: path('revoke'), label: 'admin.tickets.revoke', confirm: t('admin.tickets.revoke.confirm') }} />
          </div>
        )}
      </div>
    </div>
  )
}
