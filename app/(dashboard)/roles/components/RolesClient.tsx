'use client'

import { useTransition } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { useLanguage } from '@/lib/hooks/useLanguage'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '@/components/ui/select'
import History from './History'
import { RoleBoard } from './RoleBoard'
import type { RoleEvent } from '@/lib/roles/types'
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

  return (
    <div className="py-8 pb-16 max-w-5xl mx-auto px-4 lg:px-6">
      {/* 2611-DEV-843: the site's view switch — the shared Tabs at the top of the
          page, as on Library — instead of a one-off History toggle. */}
      <Tabs value={tab} onValueChange={(v) => setParam('tab', v)}>
        <TabsList className="mb-6">
          <TabsTrigger value="quarter">{t('event.roles.tab.quarter')}</TabsTrigger>
          <TabsTrigger value="history">{t('event.roles.view.history')}</TabsTrigger>
        </TabsList>

        {isPending && (
          <p className="text-xs animate-pulse mb-4" style={{ color: 'var(--status-success-fg)' }}>
            {t('event.roles.updating')}
          </p>
        )}

        <TabsContent value="quarter">
          <div className="flex items-center gap-2 mb-4">
            <Select value={selectedYear.toString()} onValueChange={(v) => setParam('year', v)}>
              <SelectTrigger className="w-20 h-8 px-2 text-xs" aria-label={t('event.roles.year')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {yearOptions.map((y) => (
                  <SelectItem key={y} value={y.toString()}>{y}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Tabs value={`Q${selectedQuarter}`} onValueChange={(v) => setParam('quarter', v.replace('Q', ''))}>
              <TabsList className="h-8 p-0.5 gap-0.5">
                {[1, 2, 3, 4].map((q) => (
                  <TabsTrigger key={q} value={`Q${q}`} className="w-9 h-7 px-0 text-xs">Q{q}</TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          </div>
          <RoleBoard events={quarterEvents} viewer={viewer} currentTime={currentTime} />
        </TabsContent>

        <TabsContent value="history">
          <History data={participationHistoryData} />
        </TabsContent>
      </Tabs>
    </div>
  )
}
