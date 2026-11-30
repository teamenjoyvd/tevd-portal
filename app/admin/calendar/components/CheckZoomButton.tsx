'use client'

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/apiClient'
import { useLanguage } from '@/lib/hooks/useLanguage'
import { ATTENTION_KEY } from './NeedsAttention'

/**
 * 2612-DEV-917: run Zoom discovery now instead of waiting for the daily job.
 * New and refused webinars then show under Needs attention.
 */
export function CheckZoomButton({ disabled, zoomOptionsKey }: { disabled: boolean; zoomOptionsKey: readonly unknown[] }) {
  const { t } = useLanguage()
  const qc = useQueryClient()
  const check = useMutation({
    mutationFn: () => apiClient('/api/admin/zoom/discoveries', { method: 'POST', body: JSON.stringify({ action: 'check' }) }),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ATTENTION_KEY })
      qc.invalidateQueries({ queryKey: zoomOptionsKey })
    },
  })
  const label = check.isError
    ? t('admin.zoom.discovery.failed')
    : check.isSuccess
      ? t('admin.zoom.discovery.checked')
      : t('admin.zoom.discovery.check')
  return (
    <button
      onClick={() => check.mutate()}
      disabled={disabled || check.isPending}
      aria-live="polite"
      className="px-4 py-2 rounded-xl text-sm font-semibold border transition-colors hover:bg-hover-surface disabled:opacity-40"
      style={{
        borderColor: check.isError ? 'var(--brand-crimson)' : 'var(--border-default)',
        color: check.isError ? 'var(--brand-crimson)' : 'var(--text-secondary)',
      }}
    >
      {label}
    </button>
  )
}
