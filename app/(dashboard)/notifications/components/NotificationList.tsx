'use client'

import { Bell } from 'lucide-react'
import { toast } from 'sonner'
import { useLanguage } from '@/lib/hooks/useLanguage'
import { useDeleteNotification, useSetRead, type Notification } from '@/lib/hooks/useNotifications'
import { DAY_GROUP_LABELS, groupByDay } from '@/lib/notifications/when'
import NotificationRow from './NotificationRow'

type Props = {
  items: Notification[]
  isLoading: boolean
  isError: boolean
  /** Rows of the previous filter, shown while the new filter loads. */
  isStale: boolean
  filtersActive: boolean
  hasNextPage: boolean
  isFetchingNextPage: boolean
  onLoadMore: () => void
  onRetry: () => void
  onClearFilters: () => void
}

export default function NotificationList(props: Props) {
  const { items, isLoading, isError, isStale, filtersActive, hasNextPage, isFetchingNextPage } = props
  const { t } = useLanguage()
  const setRead = useSetRead()
  const deleteOne = useDeleteNotification()
  const fail = () => toast.error(t('notif.actionError'))

  if (isLoading) {
    return (
      <div className="space-y-2" aria-busy>
        {[0, 1, 2, 3, 4].map(i => (
          <div key={i} className="h-20 rounded-container animate-pulse" style={{ backgroundColor: 'var(--skeleton-base)' }} />
        ))}
      </div>
    )
  }

  if (isError && items.length === 0) {
    return (
      <div className="text-center py-16">
        <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{t('notif.loadError')}</p>
        <button type="button" onClick={props.onRetry} className="text-sm mt-2 hover:underline" style={{ color: 'var(--status-alert-fg)' }}>
          {t('notif.retry')}
        </button>
      </div>
    )
  }

  if (items.length === 0) {
    return filtersActive ? (
      <div className="text-center py-16">
        <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{t('notif.noMatch')}</p>
        <button type="button" onClick={props.onClearFilters} className="text-sm mt-2 hover:underline" style={{ color: 'var(--status-alert-fg)' }}>
          {t('notif.clearFilters')}
        </button>
      </div>
    ) : (
      <div className="text-center py-20">
        <div className="w-16 h-16 rounded-container flex items-center justify-center mx-auto mb-4" style={{ backgroundColor: 'var(--hover-surface)' }}>
          <Bell size={28} strokeWidth={1.5} style={{ color: 'var(--text-secondary)' }} aria-hidden />
        </div>
        <p className="font-medium" style={{ color: 'var(--text-primary)' }}>{t('notif.allCaughtUp')}</p>
        <p className="text-sm mt-1" style={{ color: 'var(--text-secondary)' }}>{t('notif.empty')}</p>
      </div>
    )
  }

  const now = new Date().toISOString()

  return (
    <div className={`space-y-6 transition-opacity ${isStale ? 'opacity-60' : ''}`} aria-busy={isStale}>
      {groupByDay(items, now).map(({ group, rows }) => (
        <section key={group} aria-labelledby={`notif-group-${group}`}>
          <h2 id={`notif-group-${group}`} className="text-xs font-semibold uppercase tracking-wider mb-2"
            style={{ color: 'var(--text-secondary)' }}>
            {t(DAY_GROUP_LABELS[group])}
          </h2>
          <ul className="space-y-2">
            {rows.map(n => (
              <NotificationRow
                key={n.id}
                n={n}
                now={now}
                onSetRead={read => setRead.mutate({ id: n.id, read }, { onError: fail })}
                onDelete={() => deleteOne.mutate(n.id, { onError: fail })}
              />
            ))}
          </ul>
        </section>
      ))}

      {hasNextPage && (
        <div className="flex justify-center">
          <button
            type="button"
            onClick={props.onLoadMore}
            disabled={isFetchingNextPage}
            className="h-10 px-5 rounded-control text-sm font-medium border transition-colors hover:bg-hover-surface disabled:opacity-50"
            style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
          >
            {t('notif.loadMore')}
          </button>
        </div>
      )}
    </div>
  )
}
