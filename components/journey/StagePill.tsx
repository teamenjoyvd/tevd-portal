'use client'

import { useLanguage } from '@/lib/hooks/useLanguage'
import type { TranslationKey } from '@/lib/i18n'
import type { Exit, Stage } from '@/lib/journey'

/**
 * ADR-022 journey: a stage, or the exit that replaced it. Every entry is a
 * --status-* token pair (bg + fg), redefined under [data-theme="dark"].
 */
export const JOURNEY_STYLES: Record<Stage | Exit, { bg: string; color: string }> = {
  registered:     { bg: 'var(--status-neutral-bg)', color: 'var(--status-neutral-fg)' },
  email_received: { bg: 'var(--status-info-bg)',    color: 'var(--status-info-fg)'    },
  clicked:        { bg: 'var(--status-pending-bg)', color: 'var(--status-pending-fg)' },
  in_meeting:     { bg: 'var(--status-info-bg)',    color: 'var(--status-info-fg)'    },
  participated:   { bg: 'var(--status-success-bg)', color: 'var(--status-success-fg)' },
  cancelled:      { bg: 'var(--status-neutral-bg)', color: 'var(--status-neutral-fg)' },
  revoked:        { bg: 'var(--status-neutral-bg)', color: 'var(--status-neutral-fg)' },
  zoom_pending:   { bg: 'var(--status-pending-bg)', color: 'var(--status-pending-fg)' },
  zoom_failed:    { bg: 'var(--status-alert-bg)',   color: 'var(--status-alert-fg)'   },
  no_email:       { bg: 'var(--status-alert-bg)',   color: 'var(--status-alert-fg)'   },
  // Delivery tracking is down, so nobody knows (2612-DEV-923): not an alert.
  email_unknown:  { bg: 'var(--status-neutral-bg)', color: 'var(--status-neutral-fg)' },
  // Asked for a place on a full event (2612-DEV-926): an admin acts on it.
  waitlisted:     { bg: 'var(--status-pending-bg)', color: 'var(--status-pending-fg)' },
}

export function journeyLabelKey(stage: Stage, exit: Exit | null): TranslationKey {
  return (exit !== null ? `cal.reg.exit.${exit}` : `cal.reg.stage.${stage}`) as TranslationKey
}

/** The exit replaces the stage on the pill: it is what needs saying. */
export function StagePill({ stage, exit, className = '' }: { stage: Stage; exit: Exit | null; className?: string }) {
  const { t } = useLanguage()
  const style = JOURNEY_STYLES[exit ?? stage]
  return (
    <span
      data-testid="registration-stage"
      className={`text-[10px] font-semibold px-2 py-0.5 rounded-control whitespace-nowrap ${className}`}
      style={{ backgroundColor: style.bg, color: style.color }}
    >
      {t(journeyLabelKey(stage, exit))}
    </span>
  )
}
