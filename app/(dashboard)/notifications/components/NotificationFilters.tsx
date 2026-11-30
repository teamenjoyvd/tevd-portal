'use client'

import { useEffect, useState } from 'react'
import { Search, X } from 'lucide-react'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useLanguage } from '@/lib/hooks/useLanguage'
import { FEED_CATEGORIES, toneStyle } from '@/lib/notifications/registry'
import type { FeedFilters, ReadStatus } from '@/lib/notifications/feed-query'

type Props = {
  filters: FeedFilters
  onChange: (next: FeedFilters) => void
}

const STATUSES: { value: ReadStatus; label: 'notif.filter.all' | 'notif.filter.unread' | 'notif.filter.read' }[] = [
  { value: 'all', label: 'notif.filter.all' },
  { value: 'unread', label: 'notif.filter.unread' },
  { value: 'read', label: 'notif.filter.read' },
]

export default function NotificationFilters({ filters, onChange }: Props) {
  const { t } = useLanguage()
  const [search, setSearch] = useState(filters.q)

  // The search is filtered on the server: wait for a pause in typing.
  useEffect(() => {
    if (search === filters.q) return
    const id = setTimeout(() => onChange({ ...filters, q: search }), 300)
    return () => clearTimeout(id)
  }, [search, filters, onChange])

  // A "clear filters" from outside resets the box too (state adjusted during
  // render, not in an effect: https://react.dev/learn/you-might-not-need-an-effect).
  const [syncedQ, setSyncedQ] = useState(filters.q)
  if (filters.q !== syncedQ) {
    setSyncedQ(filters.q)
    setSearch(filters.q)
  }

  return (
    <div className="space-y-3 mb-6">
      <div className="relative">
        <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
          style={{ color: 'var(--text-secondary)' }} aria-hidden />
        <input
          type="search"
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder={t('notif.searchPlaceholder')}
          aria-label={t('notif.searchPlaceholder')}
          className="w-full h-10 pl-9 pr-9 rounded-container text-sm border transition-colors [&::-webkit-search-cancel-button]:hidden"
          style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-card)', color: 'var(--text-primary)' }}
        />
        {search && (
          <button type="button" onClick={() => setSearch('')} aria-label={t('notif.clearFilters')}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center rounded-control hover:bg-hover-surface"
            style={{ color: 'var(--text-secondary)' }}>
            <X size={14} />
          </button>
        )}
      </div>

      <ToggleGroup
        type="single"
        value={filters.status}
        onValueChange={v => { if (v) onChange({ ...filters, status: v as ReadStatus }) }}
        aria-label={t('notif.filter.status')}
        className="justify-start"
      >
        {STATUSES.map(s => (
          <ToggleGroupItem key={s.value} value={s.value} size="default">
            {t(s.label)}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>

      {/* One scrolling row at 390px rather than three wrapped lines of chips. */}
      <div role="group" aria-label={t('notif.filter.type')}
        className="-mx-4 px-4 flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <Chip active={filters.category === null} onClick={() => onChange({ ...filters, category: null })}
          activeBg="var(--text-primary)" activeFg="var(--bg-global)">
          {t('notif.filter.allTypes')}
        </Chip>
        {FEED_CATEGORIES.map(c => {
          const tone = toneStyle(c.tone)
          const active = filters.category === c.id
          return (
            <Chip key={c.id} active={active}
              onClick={() => onChange({ ...filters, category: active ? null : c.id })}
              activeBg={tone.bg} activeFg={tone.color} outline={tone.color}>
              {t(c.label)}
            </Chip>
          )
        })}
      </div>
    </div>
  )
}

function Chip({ active, onClick, activeBg, activeFg, outline, children }: {
  active: boolean
  onClick: () => void
  activeBg: string
  activeFg: string
  outline?: string
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className="flex-shrink-0 h-8 px-3 rounded-control text-xs font-medium whitespace-nowrap transition-colors"
      style={{
        backgroundColor: active ? activeBg : 'var(--hover-surface)',
        color: active ? activeFg : 'var(--text-secondary)',
        outline: active && outline ? `1.5px solid ${outline}` : 'none',
        outlineOffset: -1.5,
      }}
    >
      {children}
    </button>
  )
}
