import { t } from '@/lib/i18n'
import type { BpFill } from '@/lib/server/bp/session'

const TONE: Record<BpFill, string> = { open: 'success', filling: 'pending', full: 'alert' }

/** Three states and never a count (ADR-024). */
export function BpFillBadge({ fill, lang }: { fill: BpFill; lang: 'en' | 'bg' }) {
  const tone = TONE[fill]
  return (
    <p data-testid="bp-fill" data-fill={fill} className="inline-block rounded-control px-2.5 py-1 text-xs font-semibold mb-4"
      style={{ backgroundColor: `var(--status-${tone}-bg)`, color: `var(--status-${tone}-fg)` }}>
      {t(`tickets.bp.${fill}`, lang)}
    </p>
  )
}
