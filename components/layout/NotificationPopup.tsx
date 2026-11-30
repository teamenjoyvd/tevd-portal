'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useRecentNotifications, useSetRead, useUnreadCount, type Notification } from '@/lib/hooks/useNotifications'
import { useLanguage } from '@/lib/hooks/useLanguage'
import { TYPE_LABELS, categoryOf, safeActionUrl, toneStyle } from '@/lib/notifications/registry'
import { notificationTime } from '@/lib/notifications/when'

type Props = {
  onClose: () => void
}

/** The bell's dropdown: the five newest notifications and a link to the page. */
export default function NotificationPopup({ onClose }: Props) {
  const { data: recent = [], isLoading, isError } = useRecentNotifications(5)
  const unreadCount = useUnreadCount()
  const setRead = useSetRead()
  const router = useRouter()
  const { t, lang } = useLanguage()
  const now = new Date().toISOString()

  function open(n: Notification) {
    if (!n.is_read) setRead.mutate({ id: n.id, read: true })
    onClose()
    const target = safeActionUrl(n.action_url)
    if (!target) return
    if (target.internal) router.push(target.href)
    else window.location.assign(target.href)
  }

  return (
    <div className="flex flex-col w-[min(320px,calc(100vw-24px))] max-h-[420px]">
      <div className="flex items-center justify-between px-4 py-3 border-b flex-shrink-0"
        style={{ borderColor: 'var(--border-default)' }}>
        <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
          {t('nav.notifications')}
        </p>
        {unreadCount > 0 && (
          <span
            className="text-[10px] font-bold px-2 py-0.5 rounded-control"
            style={{ backgroundColor: 'var(--brand-crimson)', color: 'var(--brand-parchment)' }}
          >
            {t('notif.unread').replace('{n}', String(unreadCount))}
          </span>
        )}
      </div>

      <div className="overflow-y-auto flex-1">
        {isLoading ? (
          <div className="px-4 py-6 space-y-3">
            {[0, 1, 2].map(i => (
              <div key={i} className="h-10 rounded-container animate-pulse"
                style={{ backgroundColor: 'var(--skeleton-base)' }} />
            ))}
          </div>
        ) : isError ? (
          <p className="px-4 py-8 text-center text-sm" style={{ color: 'var(--text-secondary)' }}>
            {t('notif.loadError')}
          </p>
        ) : recent.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm" style={{ color: 'var(--text-secondary)' }}>
            {t('notif.empty')}
          </p>
        ) : (
          <ul className="py-1">
            {recent.map(n => {
              const tone = toneStyle(categoryOf(n.type).tone)
              return (
                <li key={n.id}>
                  <button
                    type="button"
                    onClick={() => open(n)}
                    className="w-full text-left px-4 py-3 flex items-start gap-3 transition-colors hover:bg-hover-surface focus-visible:bg-hover-surface outline-none"
                  >
                    <span className="flex-shrink-0 mt-1.5 w-1.5 h-1.5 rounded-full"
                      style={{ backgroundColor: n.is_read ? 'transparent' : 'var(--brand-crimson)' }}
                      aria-hidden />
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm leading-snug truncate"
                        style={{ color: 'var(--text-primary)', fontWeight: n.is_read ? 400 : 600 }}>
                        {n.title}
                      </span>
                      <span className="block text-xs mt-0.5 line-clamp-1" style={{ color: 'var(--text-secondary)' }}>
                        {n.message}
                      </span>
                      <span className="flex items-center gap-2 mt-1 text-[10px]" style={{ color: 'var(--text-secondary)' }}>
                        <span className="px-1.5 py-px rounded-control font-medium"
                          style={{ backgroundColor: tone.bg, color: tone.color }}>
                          {t(TYPE_LABELS[n.type])}
                        </span>
                        {notificationTime(n.created_at, now, t, lang)}
                      </span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <div className="flex-shrink-0 border-t" style={{ borderColor: 'var(--border-default)' }}>
        <Link
          href="/notifications"
          onClick={onClose}
          className="flex items-center justify-center px-4 py-3 text-xs font-semibold tracking-wide transition-colors hover:bg-hover-surface"
          style={{ color: 'var(--status-alert-fg)' }}
        >
          {t('notif.viewAll')}
        </Link>
      </div>
    </div>
  )
}
