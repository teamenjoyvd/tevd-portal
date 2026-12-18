'use client'

import { Suspense, type ReactNode } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import AdminTabs, { TabsContent } from '@/app/admin/components/AdminTabs'
import { useLanguage } from '@/lib/hooks/useLanguage'
import type { TranslationKey } from '@/lib/i18n'

export type EventTab = 'overview' | 'people' | 'door' | 'reminders'

type Props = { panels: Partial<Record<EventTab, ReactNode>> }

const ORDER: EventTab[] = ['overview', 'people', 'door', 'reminders']

/**
 * The admin event page's tabs (2612-DEV-1076, ADR-026). `?tab=` picks one, so
 * a link can open People or the Door directly. A tab with no panel (the door
 * on another day) is left out.
 */
export function EventTabs(props: Props) {
  return (
    <Suspense>
      <EventTabsInner {...props} />
    </Suspense>
  )
}

function EventTabsInner({ panels }: Props) {
  const { t } = useLanguage()
  const router = useRouter()
  const tabs = ORDER.filter((k) => panels[k] !== undefined)
  const wanted = useSearchParams().get('tab')
  const tab = tabs.find((k) => k === wanted) ?? 'overview'

  return (
    <AdminTabs
      tabs={tabs.map((key) => ({ key, label: t(`admin.event.tab.${key}` as TranslationKey) }))}
      value={tab}
      onValueChange={(val) => router.replace(`?tab=${val}`, { scroll: false })}
    >
      {tabs.map((key) => (
        <TabsContent key={key} value={key}>{panels[key]}</TabsContent>
      ))}
    </AdminTabs>
  )
}
