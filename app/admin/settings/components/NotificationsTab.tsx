'use client'

import { formatDateTime } from '@/lib/format'
import { useLanguage } from '@/lib/hooks/useLanguage'

const PAGE_SIZE = 50

type NotificationRow = {
  id: string
  created_at: string
  type: string
  title: string
  is_read: boolean
  deleted_at: string | null
  profiles: { first_name: string; last_name: string } | null
}

interface NotificationsTabProps {
  rows: NotificationRow[]
  page: number
  count: number
}

export function NotificationsTab({ rows, page, count }: NotificationsTabProps) {
  // Locale comes from the LangProvider (tevd_lang cookie), not a hardcoded
  // 'en' — otherwise switching to BG left this whole table in English.
  const { t } = useLanguage()
  const totalPages = Math.ceil(count / PAGE_SIZE)

  function buildUrl(p: number) {
    return `/admin/settings?tab=notifications&page=${p}`
  }

  return (
    <div>
      {/* Card-stack under md, grid at md+ — mirrors EmailLogTable.tsx:164-183.
          The old markup was a 6-col whitespace-nowrap table whose
          overflow-x-auto sat inside an overflow-hidden parent, so at 390px it
          overflowed and could not be scrolled. */}
      <div className="rounded-container border overflow-hidden" style={{ borderColor: 'var(--border-default)' }}>
        <div
          className="hidden md:grid md:grid-cols-[auto_auto_1fr_1fr_auto_auto] gap-4 px-4 py-3 text-xs font-semibold tracking-widest uppercase"
          style={{ backgroundColor: 'var(--bg-card)', color: 'var(--text-secondary)', borderBottom: '1px solid var(--border-default)' }}
        >
          <span>{t('admin.notifications.col.created')}</span>
          <span>{t('admin.notifications.col.type')}</span>
          <span>{t('admin.notifications.col.title')}</span>
          <span>{t('admin.notifications.col.member')}</span>
          <span>{t('admin.notifications.col.read')}</span>
          <span>{t('admin.notifications.col.deleted')}</span>
        </div>

        {rows.map((row, i) => {
          const memberName = row.profiles
            ? `${row.profiles.first_name} ${row.profiles.last_name}`
            : '—'
          const isDeleted = !!row.deleted_at
          return (
            <div
              key={row.id}
              className="px-4 py-3 text-sm flex flex-col md:grid md:grid-cols-[auto_auto_1fr_1fr_auto_auto] md:items-center gap-1.5 md:gap-4"
              style={{
                backgroundColor: isDeleted ? 'var(--status-alert-bg)' : i % 2 === 0 ? 'var(--bg-card)' : 'var(--bg-global)',
                borderTop: i > 0 ? '1px solid var(--border-default)' : 'none',
                opacity: isDeleted ? 0.7 : 1,
              }}
            >
              <span className="text-xs md:whitespace-nowrap" style={{ color: 'var(--text-secondary)' }}>
                {formatDateTime(row.created_at)}
              </span>
              <span className="text-xs font-medium px-2 py-0.5 rounded-control w-fit"
                style={{ backgroundColor: 'var(--hover-surface)', color: 'var(--text-secondary)' }}>{row.type}</span>
              <span className="truncate" style={{ color: 'var(--text-primary)' }}>{row.title}</span>
              <span className="truncate md:whitespace-nowrap" style={{ color: 'var(--text-primary)' }}>{memberName}</span>
              {row.is_read ? (
                <span className="text-xs font-medium px-2 py-0.5 rounded-control w-fit"
                  style={{ backgroundColor: 'var(--border-default)', color: 'var(--brand-forest)' }}>{t('admin.notifications.badge.read')}</span>
              ) : (
                <span className="text-xs font-medium px-2 py-0.5 rounded-control w-fit"
                  style={{ backgroundColor: 'var(--status-alert-bg)', color: 'var(--status-alert-fg)' }}>{t('admin.notifications.badge.unread')}</span>
              )}
              {/* Deleted-at: hidden on mobile when absent — without the column
                  header there it would read as a second, unexplained date. */}
              <span
                className={`text-xs md:whitespace-nowrap ${row.deleted_at ? '' : 'hidden md:inline'}`}
                style={{ color: 'var(--text-secondary)' }}
              >
                {row.deleted_at ? formatDateTime(row.deleted_at) : '—'}
              </span>
            </div>
          )
        })}

        {rows.length === 0 && (
          <p className="px-4 py-12 text-center text-sm" style={{ color: 'var(--text-secondary)' }}>{t('admin.notifications.empty')}</p>
        )}
      </div>

      {totalPages > 1 && (
        <div className="flex items-center justify-between gap-3 flex-wrap mt-6">
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            {t('admin.notifications.pagination.info')
              .replace('{{page}}', String(page))
              .replace('{{total}}', String(totalPages))
              .replace('{{count}}', String(count))}
          </p>
          <div className="flex items-center gap-2">
            {page > 1 && (
              <a href={buildUrl(page - 1)}
                className="px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors hover:bg-hover-surface"
                style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}>{t('admin.notifications.pagination.prev')}</a>
            )}
            {page < totalPages && (
              <a href={buildUrl(page + 1)}
                className="px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors hover:bg-hover-surface"
                style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}>{t('admin.notifications.pagination.next')}</a>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
