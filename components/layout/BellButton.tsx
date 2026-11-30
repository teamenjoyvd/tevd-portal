'use client'

import { useState } from 'react'
import { useUnreadCount } from '@/lib/hooks/useNotifications'
import { useLanguage } from '@/lib/hooks/useLanguage'
import NotificationPopup from './NotificationPopup'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'

/**
 * Isolated client component so that useUnreadCount (→ useQuery)
 * is always behind a <Suspense> boundary in Header.
 * Without this isolation, React 19 throws #310 on SSR-prerendered routes
 * because useQuery's internal useMemo runs during the prerender pass.
 */
export default function BellButton() {
  const unread = useUnreadCount()
  const { t } = useLanguage()
  const label = unread > 0
    ? `${t('nav.notifications')}, ${t('notif.unread').replace('{n}', String(unread))}`
    : t('nav.notifications')
  const [open, setOpen] = useState(false)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          className="interactive relative w-8 h-8 flex items-center justify-center rounded-lg hover:bg-hover-surface transition-colors"
          aria-label={label}
        >
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none"
            stroke="var(--text-nav)" strokeWidth="1.8"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/>
            <path d="M13.73 21a2 2 0 0 1-3.46 0"/>
          </svg>
          {unread > 0 && (
            <span
              aria-hidden
              className="absolute top-0.5 right-0.5 min-w-[15px] h-[15px] text-on-accent text-[9px] font-bold rounded-full flex items-center justify-center px-1"
              style={{ backgroundColor: 'var(--brand-crimson)' }}
            >
              {unread > 99 ? '99+' : unread}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent>
        <NotificationPopup onClose={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  )
}
