'use client'

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { apiClient } from '@/lib/apiClient'
import type { TranslationKey } from '@/lib/i18n'
import { TicketAction } from '@/components/tickets/TicketAction'
import { JOURNEY_STYLES } from './styles'
import type { EventRegistration } from './types'

type Props = {
  eventId: string
  t: (key: TranslationKey) => string
  isAdmin?: boolean
}

type Filter = 'all' | 'online' | 'in_person' | 'attention'
const FILTERS: Filter[] = ['all', 'online', 'in_person', 'attention']

/** Stuck before the meeting: what an admin or sharer should look at. */
const ATTENTION = new Set(['zoom_pending', 'zoom_failed', 'no_email'])

function matches(r: EventRegistration, f: Filter): boolean {
  if (f === 'online') return r.mode === 'online'
  if (f === 'in_person') return r.mode === 'in_person'
  if (f === 'attention') return r.exit !== null && ATTENTION.has(r.exit)
  return true
}

/** The exit replaces the stage on the pill: it is what needs saying. */
function pill(r: EventRegistration): keyof typeof JOURNEY_STYLES {
  return r.exit ?? r.stage
}

/**
 * The Registrations roster (2608-DEV-709, ADR-022). Every viewer hits the same
 * route; the tiering (admin all / core subtree / member own) and each person's
 * stage are decided server-side by event_journey, so this component never
 * filters by who is asking or derives a stage.
 */
export default function RegistrationsTab({ eventId, t, isAdmin = false }: Props) {
  const queryKey = ['event-registrations', eventId] as const
  const [filter, setFilter] = useState<Filter>('all')
  const { data, isLoading, isError } = useQuery<{ registrations: EventRegistration[] }>({
    queryKey,
    queryFn: () => apiClient(`/api/events/${eventId}/registrations`),
  })

  if (isLoading) {
    return (
      <div className="px-4 py-3 space-y-2">
        {[...Array(3)].map((_, i) => (
          <div key={i} className="h-10 rounded-container animate-pulse" style={{ backgroundColor: 'var(--skeleton-base)' }} />
        ))}
      </div>
    )
  }

  // A failed fetch must not read as "nobody registered". The 403 branch is
  // reachable in normal use (the route rejects the guest role), so `data`
  // being undefined is not evidence of an empty roster.
  if (isError) {
    return (
      <div className="px-4 py-6 text-center">
        <p className="text-xs" style={{ color: 'var(--status-alert-fg)' }}>{t('cal.reg.error')}</p>
      </div>
    )
  }

  const registrations = data?.registrations ?? []

  if (registrations.length === 0) {
    return (
      <div className="px-4 py-6 text-center">
        <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('cal.reg.empty')}</p>
      </div>
    )
  }

  const counts = Object.fromEntries(FILTERS.map(f => [f, registrations.filter(r => matches(r, f)).length])) as Record<Filter, number>
  // Online / In person only on an event that has both; attention only when someone needs it.
  const bothModes = counts.online > 0 && counts.in_person > 0
  const visible = (f: Filter) =>
    f === 'all' || f === filter || (f === 'attention' ? counts.attention > 0 : bothModes)
  const shown = registrations.filter(r => matches(r, filter))

  return (
    <div className="px-4 py-3 space-y-2">
      <div className="flex gap-1.5 overflow-x-auto pb-1" role="group" aria-label={t('cal.tab.registrations')}>
        {FILTERS.filter(visible).map(f => (
          <button
            key={f}
            type="button"
            aria-pressed={filter === f}
            data-testid={`registration-filter-${f}`}
            onClick={() => setFilter(f)}
            className={`flex-shrink-0 rounded-xl px-3 text-xs font-semibold border ${filter === f ? 'text-on-accent' : ''}`}
            style={{
              minHeight: 36,
              borderColor: filter === f ? 'var(--brand-forest)' : 'var(--border-default)',
              backgroundColor: filter === f ? 'var(--brand-forest)' : 'var(--bg-card)',
              ...(filter === f ? {} : { color: f === 'attention' ? 'var(--status-alert-fg)' : 'var(--text-primary)' }),
            }}
          >
            {t(`cal.reg.filter.${f}` as TranslationKey)} {counts[f]}
          </button>
        ))}
      </div>

      {shown.length === 0 && (
        <p className="text-xs text-center py-4" style={{ color: 'var(--text-secondary)' }}>{t('cal.reg.filter.none')}</p>
      )}

      {shown.map(r => {
        const key = pill(r)
        const style = JOURNEY_STYLES[key]
        const label = t((r.exit !== null ? `cal.reg.exit.${r.exit}` : `cal.reg.stage.${r.stage}`) as TranslationKey)
        const ticket = isAdmin && r.source === 'admission'
        const path = (action: string) => `admissions/${r.id}/${action}`

        return (
          <div
            key={`${r.source}-${r.id}`}
            // Test hooks, same convention as PaymentsLedgerClient.tsx:209/289:
            // a registrant may ALSO appear as another row's sharer, so a bare
            // text locator is ambiguous by design of this list.
            data-testid="registration-row"
            data-stage={r.stage}
            data-exit={r.exit ?? ''}
            className="rounded-container p-2.5"
            style={{ backgroundColor: 'var(--bg-card-raised)', border: '1px solid var(--border-default)' }}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <p data-testid="registration-name" className="text-xs font-semibold truncate" style={{ color: 'var(--text-primary)' }}>{r.registrant}</p>
                  {r.is_member && (
                    <span
                      className="text-[9px] font-semibold px-1.5 py-0.5 rounded-xl flex-shrink-0"
                      style={{ backgroundColor: 'var(--status-info-bg)', color: 'var(--status-info-fg)' }}
                    >
                      {t('cal.reg.member')}
                    </span>
                  )}
                </div>
                {/* event_journey returns a member's email to admins only. */}
                {r.email !== null && r.email !== '' && (
                  <p className="text-[10px] truncate" style={{ color: 'var(--text-secondary)' }}>{r.email}</p>
                )}
                {r.sharer_name !== null && r.sharer_name !== '' ? (
                  <p className="text-[10px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    {t('profile.invites.via')} <span style={{ color: 'var(--link)' }}>{r.sharer_name}</span>
                  </p>
                ) : (
                  !r.is_member && (
                    <p className="text-[10px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>{t('profile.invites.direct')}</p>
                  )
                )}
              </div>
              <div className="flex flex-col items-end gap-1 flex-shrink-0">
                <span
                  data-testid="registration-stage"
                  className="text-[10px] font-semibold px-2 py-0.5 rounded-control"
                  style={{ backgroundColor: style.bg, color: style.color }}
                >
                  {label}
                </span>
                {r.mode !== null && (
                  <span className="text-[10px]" style={{ color: 'var(--text-secondary)' }}>
                    {t(`cal.reg.mode.${r.mode}` as TranslationKey)}
                  </span>
                )}
              </div>
            </div>

            {ticket && r.exit !== 'cancelled' && (
              <div className="flex flex-wrap gap-1.5 mt-2">
                {(r.exit === 'zoom_pending' || r.exit === 'zoom_failed') && (
                  <TicketAction invalidate={queryKey} spec={{ path: path('retry'), label: 'admin.tickets.retry' }} />
                )}
                {r.pass_id !== null && (r.exit === 'no_email' || r.exit === 'zoom_failed') && (
                  <TicketAction invalidate={queryKey} spec={{
                    path: `passes/${r.pass_id}/email`, label: 'admin.tickets.email',
                    input: { label: 'admin.tickets.email.label', type: 'email', body: (v) => ({ email: v.trim() }) },
                  }} />
                )}
                <TicketAction invalidate={queryKey} spec={{ path: path('revoke'), label: 'admin.tickets.revoke', confirm: t('admin.tickets.revoke.confirm') }} />
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
