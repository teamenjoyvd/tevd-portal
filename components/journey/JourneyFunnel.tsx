'use client'

import { useLanguage } from '@/lib/hooks/useLanguage'
import type { TranslationKey } from '@/lib/i18n'
import type { Exit, FunnelBar, Stage } from '@/lib/journey'
import { StagePill } from '@/components/journey/StagePill'
import { formatDateTime } from '@/lib/format'

type NudgeRow = {
  id: string
  name: string
  stage: Stage
  exit: Exit | null
  created_at: string
}

const pct = (rate: number) => `${Math.round(rate * 100)}%`

/**
 * One journey funnel (ADR-022 §7c): link visitors, then each stage, with the
 * share of the step before that went on. Bars come from lib/journey's
 * journeyFunnel; nothing is derived here. Used by My invites and the admin
 * event hub, so the two read the same numbers the same way.
 */
export function JourneyFunnel({ bars, nudge = [], bordered = true }: { bars: FunnelBar[]; nudge?: NudgeRow[]; bordered?: boolean }) {
  const { t } = useLanguage()
  const max = Math.max(1, ...bars.map((b) => b.n))
  return (
    <div className={bordered ? 'px-4 py-3 space-y-3' : 'space-y-3'} style={bordered ? { borderTop: '1px solid var(--border-default)' } : undefined}>
      <div className="space-y-1.5" data-testid="invite-funnel">
        {bars.map(({ step, n, rate }) => (
          <div key={step} className="flex items-center gap-2" data-testid={`funnel-${step}`}>
            <span className="text-[11px] w-28 flex-shrink-0 truncate" style={{ color: 'var(--text-secondary)' }}>
              {t(`cal.reg.stage.${step}` as TranslationKey)}
            </span>
            <div className="flex-1 h-2 rounded-control" style={{ backgroundColor: 'var(--bg-card-raised)' }}>
              <div className="h-2 rounded-control" style={{ width: `${Math.round((n / max) * 100)}%`, backgroundColor: 'var(--status-info-fg)' }} />
            </div>
            <span className="text-[11px] font-semibold w-6 text-right tabular-nums" style={{ color: 'var(--text-primary)' }}>{n}</span>
            <span className="text-[10px] w-9 text-right tabular-nums" style={{ color: 'var(--text-secondary)' }} title={t('cal.reg.funnel.rate')}>
              {rate === null ? '' : pct(rate)}
            </span>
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
