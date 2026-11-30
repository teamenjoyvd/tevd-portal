'use client'

import { useCallback, useState } from 'react'
import PageHeading from '@/components/layout/PageHeading'
import PageContainer from '@/components/layout/PageContainer'
import { useLanguage } from '@/lib/hooks/useLanguage'
import { useNotificationFeed } from '@/lib/hooks/useNotifications'
import type { FeedFilters } from '@/lib/notifications/feed-query'
import NotificationToolbar from './components/NotificationToolbar'
import NotificationFilters from './components/NotificationFilters'
import NotificationList from './components/NotificationList'
import PreferencesSheet from './components/PreferencesSheet'

const NO_FILTERS: FeedFilters = { category: null, status: 'all', q: '' }

export default function NotificationsPage() {
  const { t } = useLanguage()
  const [filters, setFilters] = useState<FeedFilters>(NO_FILTERS)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const feed = useNotificationFeed(filters)

  const onFiltersChange = useCallback((next: FeedFilters) => setFilters(next), [])
  const filtersActive = filters.category !== null || filters.status !== 'all' || filters.q.trim() !== ''
  // The filter bar stays up while a filtered search is empty, so it can be undone.
  const showFilters = feed.items.length > 0 || filtersActive

  return (
    <>
      <PageHeading title={t('notif.pageTitle')} subtitle={t('notif.pageSubtitle')} />
      <PageContainer>
        <div className="max-w-2xl py-8 pb-16">
          <NotificationToolbar hasItems={feed.items.length > 0 && !filtersActive} onOpenSettings={() => setSettingsOpen(true)} />
          {showFilters && <NotificationFilters filters={filters} onChange={onFiltersChange} />}
          <NotificationList
            items={feed.items}
            isLoading={feed.isLoading}
            isError={feed.isError}
            isStale={feed.isPlaceholderData}
            filtersActive={filtersActive}
            hasNextPage={feed.hasNextPage}
            isFetchingNextPage={feed.isFetchingNextPage}
            onLoadMore={() => feed.fetchNextPage()}
            onRetry={() => feed.refetch()}
            onClearFilters={() => setFilters(NO_FILTERS)}
          />
        </div>
      </PageContainer>
      <PreferencesSheet open={settingsOpen} onOpenChange={setSettingsOpen} />
    </>
  )
}
