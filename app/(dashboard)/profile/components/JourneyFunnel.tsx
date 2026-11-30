'use client'

import { useLanguage } from '@/lib/hooks/useLanguage'
import type { TranslationKey } from '@/lib/i18n'
import type { Exit, Stage } from '@/lib/journey'
import { StagePill } from '@/components/journey/StagePill'
import { formatDateTime } from '@/lib/format'

type NudgeRow = {
  id: string
  name: string
  stage: Stage
  exit: Exit | null
  created_at: string
}

/**
 * One share link's journey (ADR-022): how many reached each stage, and who
 * stopped before the meeting. Counts come from event_journey via
 * lib/journey.funnel; nothing is derived here.
 */
export function JourneyFunnel({ stages, nudge }: { stages: { stage: Stage; n: number }[]; nudge: NudgeRow[] }) {
  const { t } = useLanguage()
  const max = Math.max(1, stages[0]?.n ?? 0)
  return (
    <div className="px-4 py-3 space-y-3" style={{ borderTop: '1px solid var(--border-default)' }}>
      <div className="space-y-1.5" data-testid="invite-funnel">
        {stages.map(({ stage, n }) => (
          <div key={stage} className="flex items-center gap-2">
            <span className="text-[11px] w-28 flex-shrink-0 truncate" style={{ color: 'var(--text-secondary)' }}>
              {t(`cal.reg.stage.${stage}` as TranslationKey)}
            </span>
            <div className="flex-1 h-2 rounded-control" style={{ backgroundColor: 'var(--bg-card-raised)' }}>
              <div className="h-2 rounded-control" style={{ width: `${Math.round((n / max) * 100)}%`, backgroundColor: 'var(--status-info-fg)' }} />
            </div>
            <span className="text-[11px] font-semibold w-6 text-right" style={{ color: 'var(--text-primary)' }}>{n}</span>
          </div>
        ))}
      </div>

      {nudge.length > 0 && (
        <div data-testid="invite-nudge">
          <p className="text-xs font-semibold mb-1.5" style={{ color: 'var(--text-primary)' }}>
            {t('profile.invites.nudge.title')} · {nudge.length}
          </p>
          <div className="space-y-1.5">
            {nudge.map((g) => (
              <div key={g.id} className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs truncate" style={{ color: 'var(--text-primary)' }}>{g.name}</p>
                  <p className="text-[10px]" style={{ color: 'var(--text-secondary)' }}>
                    {t('profile.invites.col.registered')} {formatDateTime(g.created_at)}
                  </p>
                </div>
                <StagePill stage={g.stage} exit={g.exit} className="flex-shrink-0" />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
