'use client'

import { useTransition } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { useLanguage } from '@/lib/hooks/useLanguage'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '@/components/ui/select'
import History from './History'
import { RoleBoard } from './RoleBoard'
import { boardSummary } from '@/lib/roles/board'
import type { RoleEvent } from '@/lib/roles/types'
import type { TranslationKey } from '@/lib/i18n'
import { Database } from '@/types/supabase'

type Props = {
  tab: 'quarter' | 'history'
  selectedYear: number
  selectedQuarter: number
  currentTime: string
  quarterEvents: RoleEvent[]
  participationHistoryData: Database['public']['Views']['member_roles_history']['Row'][]
  eventYears: number[]
  viewer: { profileId: string; isAdmin: boolean }
}

export default function RolesClient({
  tab,
  selectedYear,
  selectedQuarter,
  currentTime,
  quarterEvents,
  participationHistoryData,
  eventYears,
  viewer,
}: Props) {
  const { t } = useLanguage()
  const router = useRouter()
  const searchParams = useSearchParams()
  const [isPending, startTransition] = useTransition()

  const yearOptions = Array.from(new Set([selectedYear, ...(eventYears || [])])).sort((a, b) => b - a)

  function setParam(key: string, value: string) {
    const params = new URLSearchParams(searchParams.toString())
    params.set(key, value)
    startTransition(() => {
      router.replace(`/roles?${params.toString()}`, { scroll: false })
    })
  }

  const now = new Date(currentTime).getTime()
  const sum = boardSummary(quarterEvents, viewer.profileId, now)
  const count = (n: number, one: TranslationKey, other: TranslationKey) => t(n === 1 ? one : other).replace('{{n}}', String(n))
  const period = `Q${selectedQuarter} ${selectedYear}`

  // 2611-DEV-875: underline tabs, restyled from the shared Tabs so the roles
  // and keyboard handling stay Radix's.
  const tabTrigger = 'h-auto rounded-none border-b-2 border-transparent px-0 pt-0 pb-2.5 text-sm data-[state=active]:border-[var(--text-primary)] data-[state=active]:bg-transparent data-[state=active]:font-semibold data-[state=active]:shadow-none'
  const quarterItem = 'h-11 w-11 rounded-none border-r px-0 text-[13px] last:border-r-0 hover:opacity-100 hover:bg-[var(--hover-surface)] md:h-[34px] bg-[var(--bg-card)] text-[var(--text-primary)] border-[var(--border-default)] data-[state=on]:bg-[var(--text-primary)] data-[state=on]:text-[var(--bg-global)]'

  return (
    <div className="py-8 pb-16 max-w-5xl mx-auto px-4 lg:px-6">
      <header className="mb-5 flex flex-col gap-1.5">
        <h1 className="font-display text-[34px] font-semibold leading-tight" style={{ color: 'var(--text-primary)' }}>
          {t('event.roles.title')}
        </h1>
        {tab === 'quarter' && (
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            <strong className="font-medium" style={{ color: 'var(--text-primary)' }}>
              {sum.gaps === 0 ? t('event.roles.gapsNone') : count(sum.gaps, 'event.roles.gaps.one', 'event.roles.gaps.other')}
            </strong>
            {sum.gaps > 0 && <> {count(sum.gapEvents, 'event.roles.inEvents.one', 'event.roles.inEvents.other')}</>}
            {' · '}{t('event.roles.summaryMine').replace('{{n}}', String(sum.mine))}
            {' · '}{t('event.roles.summaryPending').replace('{{n}}', String(sum.pending))}
            {' · '}{period}
          </p>
        )}
      </header>
      <Tabs value={tab} onValueChange={(v) => setParam('tab', v)}>
        <TabsList
          className="mb-5 h-auto w-full justify-start gap-6 rounded-none p-0"
          style={{ backgroundColor: 'transparent', border: 0, borderBottom: '1px solid var(--border-default)' }}
        >
          <TabsTrigger value="quarter" className={tabTrigger}>{t('event.roles.tab.quarter')}</TabsTrigger>
          <TabsTrigger value="history" className={tabTrigger}>{t('event.roles.view.history')}</TabsTrigger>
        </TabsList>

        {isPending && (
          <p className="text-xs animate-pulse mb-4" style={{ color: 'var(--status-success-fg)' }}>
            {t('event.roles.updating')}
          </p>
        )}

        <TabsContent value="quarter" className="mt-0">
          <RoleBoard
            events={quarterEvents}
            viewer={viewer}
            currentTime={currentTime}
            periodControls={
              <div className="flex items-center gap-2">
                <Select value={selectedYear.toString()} onValueChange={(v) => setParam('year', v)}>
                  <SelectTrigger className="h-11 w-24 px-3 text-[13px] font-semibold md:h-9" aria-label={t('event.roles.year')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {yearOptions.map((y) => (
                      <SelectItem key={y} value={y.toString()}>{y}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <ToggleGroup
                  type="single"
                  value={String(selectedQuarter)}
                  onValueChange={(v) => { if (v) setParam('quarter', v) }}
                  aria-label={t('event.roles.quarter')}
                  className="gap-0 overflow-hidden rounded-control border"
                  style={{ borderColor: 'var(--border-default)' }}
                >
                  {[1, 2, 3, 4].map((q) => (
                    <ToggleGroupItem key={q} value={String(q)} className={quarterItem}>Q{q}</ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </div>
            }
          />
        </TabsContent>

        <TabsContent value="history">
          <History data={participationHistoryData} />
        </TabsContent>
      </Tabs>
    </div>
  )
}
