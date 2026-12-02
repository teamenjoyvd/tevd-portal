'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Link from 'next/link'
import { apiClient } from '@/lib/apiClient'
import { formatCurrency, formatDateTime } from '@/lib/format'
import { useLanguage } from '@/lib/hooks/useLanguage'
import type { EventAttention, ZoomItem } from '@/lib/server/event-attention'
import type { TranslationKey } from '@/lib/i18n'

// Under 'admin-calendar' (2612-DEV-988): every change that refreshes the event
// list (import, create, edit, delete, restore, sync) refreshes this list too.
export const ATTENTION_KEY = ['admin-calendar', 'attention']
const KEY = ATTENTION_KEY
const REASON_KEYS = {
  type: 'admin.zoom.discovery.reason.type',
  registration: 'admin.zoom.discovery.reason.registration',
  approval: 'admin.zoom.discovery.reason.approval',
} as const satisfies Record<NonNullable<ZoomItem['reason']>, TranslationKey>

/**
 * 2611-DEV-829: what the cancellation flow cannot finish on its own. Shown
 * only when something needs a person; each item leaves once resolved.
 */
export function NeedsAttention({ onImportZoom }: { onImportZoom?: (webinarId: string) => void } = {}) {
  const { t } = useLanguage()
  const qc = useQueryClient()
  const { data } = useQuery<EventAttention>({
    queryKey: KEY,
    queryFn: () => apiClient<EventAttention>('/api/admin/calendar/attention'),
  })
  const act = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'retry' | 'handled' }) =>
      apiClient(`/api/admin/calendar/attention/${id}`, { method: 'POST', body: JSON.stringify({ action }) }),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: KEY })
      qc.invalidateQueries({ queryKey: ['admin-calendar'] })
    },
  })

  const ignore = useMutation({
    mutationFn: (webinarId: string) =>
      apiClient('/api/admin/zoom/discoveries', { method: 'POST', body: JSON.stringify({ action: 'ignore', webinar_id: webinarId }) }),
    onSettled: () => qc.invalidateQueries({ queryKey: KEY }),
  })

  const zoom = data?.zoom ?? []
  const estimated = data?.estimated ?? []
  const trackingDown = data?.email_tracking_ok === false
  if (!data || (data.failed.length + data.restored.length + data.refunds.length + data.journey.length + zoom.length + estimated.length === 0 && !trackingDown)) return null

  const card = 'rounded-2xl border p-4 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4'
  const cardStyle = { borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-card)' }
  const button = 'text-xs font-semibold px-3 py-1.5 rounded-control self-start flex-shrink-0 disabled:opacity-40'
  const buttonStyle = { backgroundColor: 'var(--hover-surface)', color: 'var(--text-primary)' }

  return (
    <section aria-labelledby="needs-attention" className="mb-6 flex flex-col gap-3">
      <h2 id="needs-attention" className="text-sm font-semibold" style={{ color: 'var(--status-alert-fg)' }}>
        {t('admin.calendar.attention.title')}
      </h2>

      {trackingDown && (
        <div data-testid="attention-email-tracking" className={card} style={cardStyle}>
          <div className="min-w-0">
            <p className="text-sm font-semibold break-words" style={{ color: 'var(--text-primary)' }}>
              {t('admin.calendar.attention.trackingDown')}
            </p>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('admin.calendar.attention.trackingDownHelp')}</p>
          </div>
        </div>
      )}

      {data.failed.map((item) => (
        <div key={`failed-${item.id}`} className={card} style={cardStyle}>
          <div className="min-w-0">
            <p className="text-sm font-semibold break-words" style={{ color: 'var(--text-primary)' }}>{item.title}</p>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              {t('admin.calendar.attention.failed')} · {formatDateTime(item.start_time)}
            </p>
            {item.errors.map((e) => (
              <p key={e} className="text-xs break-all" style={{ color: 'var(--status-alert-fg)' }}>{e}</p>
            ))}
          </div>
          <button className={button} style={buttonStyle} disabled={act.isPending}
            onClick={() => act.mutate({ id: item.id, action: 'retry' })}>
            {t('admin.calendar.attention.retry')}
          </button>
        </div>
      ))}

      {data.restored.map((item) => (
        <div key={`restored-${item.id}`} className={card} style={cardStyle}>
          <div className="min-w-0">
            <p className="text-sm font-semibold break-words" style={{ color: 'var(--text-primary)' }}>{item.title}</p>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              {t('admin.calendar.attention.restored')} · {formatDateTime(item.start_time)}
            </p>
          </div>
          <button className={button} style={buttonStyle} disabled={act.isPending}
            onClick={() => act.mutate({ id: item.id, action: 'handled' })}>
            {t('admin.calendar.attention.handled')}
          </button>
        </div>
      ))}

      {data.journey.map((item) => (
        <div key={`journey-${item.id}`} data-testid="attention-journey" className={card} style={cardStyle}>
          <div className="min-w-0">
            <p className="text-sm font-semibold break-words" style={{ color: 'var(--text-primary)' }}>{item.title}</p>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{formatDateTime(item.start_time)}</p>
            <p className="text-xs" style={{ color: 'var(--status-alert-fg)' }}>
              {[
                item.no_email > 0 && `${t('admin.calendar.attention.noEmail')} ${item.no_email}`,
                item.zoom_failed > 0 && `${t('admin.calendar.attention.zoomFailed')} ${item.zoom_failed}`,
                item.unfilled_roles > 0 && `${t('admin.calendar.attention.unfilledRoles')} ${item.unfilled_roles}`,
              ].filter(Boolean).join(' · ')}
            </p>
          </div>
          <Link href={`/admin/calendar/${item.id}`} className={button} style={buttonStyle}>
            {t('admin.hub.open')}
          </Link>
        </div>
      ))}

      {estimated.map((item) => (
        <div key={`estimated-${item.id}`} data-testid="attention-estimated" className={card} style={cardStyle}>
          <div className="min-w-0">
            <p className="text-sm font-semibold break-words" style={{ color: 'var(--text-primary)' }}>{item.title}</p>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{formatDateTime(item.start_time)}</p>
            <p className="text-xs" style={{ color: 'var(--status-alert-fg)' }}>{t('admin.calendar.attention.estimated')}</p>
          </div>
          <Link href={`/admin/calendar/${item.id}`} className={button} style={buttonStyle}>
            {t('admin.hub.open')}
          </Link>
        </div>
      ))}

      {zoom.map((item) => (
        <div key={`zoom-${item.webinar_id}`} data-testid="attention-zoom" className={card} style={cardStyle}>
          <div className="min-w-0">
            <p className="text-sm font-semibold break-words" style={{ color: 'var(--text-primary)' }}>{item.topic}</p>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              {t(item.reason === 'type' ? 'admin.zoom.discovery.refused' : 'admin.zoom.discovery.new')} ·{' '}
              {item.start_time ? formatDateTime(item.start_time) : t('admin.zoom.discovery.noDate')}
            </p>
            {item.reason && (
              <p className="text-xs" style={{ color: 'var(--status-alert-fg)' }}>{t(REASON_KEYS[item.reason])}</p>
            )}
          </div>
          <div className="flex gap-2 self-start flex-shrink-0">
            {item.reason !== 'type' && onImportZoom && (
              <button className={button} style={buttonStyle} onClick={() => onImportZoom(item.webinar_id)}>
                {t('admin.zoom.discovery.import')}
              </button>
            )}
            <button className={button} style={buttonStyle} disabled={ignore.isPending}
              onClick={() => ignore.mutate(item.webinar_id)}>
              {t('admin.zoom.discovery.ignore')}
            </button>
          </div>
        </div>
      ))}

      {data.refunds.map((item) => (
        <div key={`refund-${item.pass_id}`} className={card} style={cardStyle}>
          <div className="min-w-0">
            <p className="text-sm font-semibold break-words" style={{ color: 'var(--text-primary)' }}>{item.event_title}</p>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              {t('admin.calendar.attention.refund')}
            </p>
            <p className="text-xs break-all" style={{ color: 'var(--text-primary)' }}>
              {item.holder_name} · {item.holder_email} · {formatCurrency(item.total_cents / 100, item.currency.toUpperCase())}
            </p>
          </div>
          <a href={item.stripe_url} target="_blank" rel="noopener noreferrer" className={button} style={buttonStyle}>
            {t('admin.calendar.attention.stripe')}
          </a>
        </div>
      ))}
    </section>
  )
}
