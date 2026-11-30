'use client'

import { formatDateTime } from '@/lib/format'
import { useLanguage } from '@/lib/hooks/useLanguage'
import type { ZoomWebinarOption } from '@/app/api/admin/zoom/series/route'

/** Offers the webinar that starts with this event; linking opens the usual form. */
export function ZoomMatchBox({ webinar, onLink }: { webinar: ZoomWebinarOption; onLink: () => void }) {
  const { t } = useLanguage()
  return (
    <div className="mb-4 rounded-xl border px-3 py-3 flex items-center gap-3"
      style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-card)' }}>
      <div className="flex-1 min-w-0">
        <p className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>{t('admin.zoom.match.title')}</p>
        <p className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
          {webinar.topic}{webinar.start_time ? ` · ${formatDateTime(webinar.start_time)}` : ''}
        </p>
      </div>
      <button type="button" onClick={onLink}
        className="flex-shrink-0 rounded-xl px-3 text-xs font-semibold text-on-accent hover:opacity-80 transition-opacity"
        style={{ backgroundColor: 'var(--brand-forest)', minHeight: 44 }}>
        {t('admin.zoom.match.link')}
      </button>
    </div>
  )
}
