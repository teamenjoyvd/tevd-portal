'use client'

import Link from 'next/link'
import { MailOpen, Mail, MoreHorizontal, Trash2 } from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useLanguage } from '@/lib/hooks/useLanguage'
import type { Notification } from '@/lib/hooks/useNotifications'
import { TYPE_LABELS, categoryOf, safeActionUrl, toneStyle } from '@/lib/notifications/registry'
import { notificationTime } from '@/lib/notifications/when'
import { CATEGORY_ICONS } from './category-icons'

type Props = {
  n: Notification
  now: string
  onSetRead: (read: boolean) => void
  onDelete: () => void
}

const MENU_ITEM = 'flex w-full items-center gap-2.5 px-3 py-2.5 text-sm text-left cursor-pointer data-[highlighted]:bg-hover-surface'

/**
 * One notification. The body is a single link (or, with no destination, a
 * button that marks it read) so the whole row works from the keyboard; the
 * actions menu sits beside it, never inside it.
 */
export default function NotificationRow({ n, now, onSetRead, onDelete }: Props) {
  const { t, lang } = useLanguage()
  const category = categoryOf(n.type)
  const tone = toneStyle(category.tone)
  const Icon = CATEGORY_ICONS[category.id]
  const target = safeActionUrl(n.action_url)
  const markRead = () => { if (!n.is_read) onSetRead(true) }

  const body = (
    <>
      <span className="flex-shrink-0 w-9 h-9 rounded-full flex items-center justify-center"
        style={{ backgroundColor: tone.bg, color: tone.color }} aria-hidden>
        <Icon size={16} strokeWidth={1.8} />
      </span>
      <span className="flex-1 min-w-0">
        <span className="flex items-center gap-2">
          <span className="text-sm leading-snug" style={{ color: 'var(--text-primary)', fontWeight: n.is_read ? 500 : 650 }}>
            {n.title}
          </span>
          {!n.is_read && (
            <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: 'var(--brand-crimson)' }}>
              <span className="sr-only">{t('notif.filter.unread')}</span>
            </span>
          )}
        </span>
        <span className="block text-sm mt-0.5 line-clamp-3 break-words" style={{ color: 'var(--text-secondary)' }}>
          {n.message}
        </span>
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
          <span className="px-1.5 py-px rounded-control font-medium" style={{ backgroundColor: tone.bg, color: tone.color }}>
            {t(TYPE_LABELS[n.type])}
          </span>
          <time dateTime={n.created_at}>{notificationTime(n.created_at, now, t, lang)}</time>
        </span>
      </span>
    </>
  )

  const bodyClass = 'flex flex-1 min-w-0 items-start gap-3 p-4 pr-1 text-left rounded-l-container outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus-ring)]'

  return (
    <li
      className="flex items-start rounded-container border transition-colors"
      style={{
        backgroundColor: n.is_read ? 'var(--bg-card)' : 'var(--status-pending-bg)',
        borderColor: n.is_read ? 'var(--border-default)' : 'rgba(var(--brand-sienna-rgb), 0.25)',
      }}
    >
      {target?.internal ? (
        <Link href={target.href} onClick={markRead} className={bodyClass}>{body}</Link>
      ) : target ? (
        <a href={target.href} onClick={markRead} className={bodyClass} rel="noopener noreferrer">{body}</a>
      ) : (
        <button type="button" onClick={markRead} className={bodyClass}>{body}</button>
      )}

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={t('notif.actions')}
            className="flex-shrink-0 m-2 w-9 h-9 flex items-center justify-center rounded-control transition-colors hover:bg-hover-surface outline-none focus-visible:bg-hover-surface"
            style={{ color: 'var(--text-secondary)' }}
          >
            <MoreHorizontal size={18} />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem className={MENU_ITEM} style={{ color: 'var(--text-primary)' }}
            onSelect={() => onSetRead(!n.is_read)}>
            {n.is_read ? <Mail size={15} /> : <MailOpen size={15} />}
            {n.is_read ? t('notif.markUnread') : t('notif.markRead')}
          </DropdownMenuItem>
          <DropdownMenuItem className={MENU_ITEM} style={{ color: 'var(--status-alert-fg)' }}
            onSelect={onDelete}>
            <Trash2 size={15} />
            {t('notif.delete')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  )
}
