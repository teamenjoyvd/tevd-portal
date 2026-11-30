'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Link from 'next/link'
import { apiClient } from '@/lib/apiClient'
import { formatCurrency, formatDateTime } from '@/lib/format'
import { useLanguage } from '@/lib/hooks/useLanguage'
import type { EventAttention } from '@/lib/server/event-attention'

const KEY = ['admin-calendar-attention']

/**
 * 2611-DEV-829: what the cancellation flow cannot finish on its own. Shown
 * only when something needs a person; each item leaves once resolved.
 */
export function NeedsAttention() {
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

  if (!data || data.failed.length + data.restored.length + data.refunds.length + data.journey.length === 0) return null

  const card = 'rounded-2xl border p-4 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4'
  const cardStyle = { borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-card)' }
  const button = 'text-xs font-semibold px-3 py-1.5 rounded-control self-start flex-shrink-0 disabled:opacity-40'
  const buttonStyle = { backgroundColor: 'var(--hover-surface)', color: 'var(--text-primary)' }

  return (
    <section aria-labelledby="needs-attention" className="mb-6 flex flex-col gap-3">
      <h2 id="needs-attention" className="text-sm font-semibold" style={{ color: 'var(--status-alert-fg)' }}>
        {t('admin.calendar.attention.title')}
      </h2>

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
