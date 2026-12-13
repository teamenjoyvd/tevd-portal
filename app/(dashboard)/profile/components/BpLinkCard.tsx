'use client'

import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useLanguage } from '@/lib/hooks/useLanguage'
import { apiClient } from '@/lib/apiClient'

/**
 * ADR-024 (2612-DEV-1027): the member's one permanent Business Preview link.
 * Whoever registers through it first is their lead, for every later Monday.
 */
export function BpLinkCard() {
  const { t } = useLanguage()
  const { data, isError } = useQuery({
    queryKey: ['profile-bp-link'],
    queryFn: () => apiClient<{ code: string }>('/api/profile/bp-link'),
    staleTime: Infinity,
  })
  if (isError) return null
  const url = data ? `${window.location.origin}/bp?s=${data.code}` : null

  return (
    <div className="p-4 md:p-6" style={{ borderBottom: '1px solid var(--border-default)' }}>
      <h2 className="font-display text-base font-semibold mb-1" style={{ color: 'var(--text-primary)' }}>{t('profile.invites.bpTitle')}</h2>
      <p className="text-sm mb-3" style={{ color: 'var(--text-secondary)' }}>{t('profile.invites.bpIntro')}</p>
      <div className="flex flex-col sm:flex-row gap-2">
        <input readOnly aria-label={t('profile.invites.bpTitle')} value={url ?? ''} data-testid="bp-link"
          className="flex-1 min-w-0 rounded-control px-3 py-2 text-sm min-h-11"
          style={{ backgroundColor: 'var(--bg-global)', border: '1px solid var(--border-default)', color: 'var(--text-primary)' }} />
        <button type="button" disabled={url === null} className="rounded-control px-4 py-2 text-sm font-semibold min-h-11 text-on-accent disabled:opacity-40"
          style={{ backgroundColor: 'var(--brand-crimson)' }}
          onClick={() => {
            if (url === null) return
            navigator.clipboard.writeText(url).then(
              () => toast.success(t('profile.invites.bpCopied')),
              () => toast.error(t('profile.invites.bpCopyFailed')),
            )
          }}>
          {t('profile.invites.bpCopy')}
        </button>
      </div>
    </div>
  )
}
