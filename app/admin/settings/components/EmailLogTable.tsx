'use client'

import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { t } from '@/lib/i18n'
import { fetchJson } from '@/lib/utils/fetchJson'
import { formatDateTime } from '@/lib/format'

// ── Types ────────────────────────────────────────────────────────────────────

type EmailLogRow = {
  id: string
  template: string
  recipient: string
  status: string
  error: string | null
  resend_id: string | null
  created_at: string
  sent_at: string | null
  /** A queued email, or one whose content was kept (2612-DEV-1058). */
  can_retry: boolean
  delivered_at: string | null
  bounced_at: string | null
}

type LogsResponse = {
  rows: EmailLogRow[]
  total: number
  /** 2612-DEV-960: false when the Resend webhook isn't arriving; null when unknown. */
  tracking_ok: boolean | null
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function statusPill(status: string) {
  if (status === 'sent') return { bg: 'var(--status-success-bg)', color: 'var(--status-success-fg)' }
  if (status === 'failed') return { bg: 'var(--status-alert-bg)', color: 'var(--status-alert-fg)' }
  return { bg: 'var(--status-pending-bg)', color: 'var(--status-pending-fg)' }
}

function formatDate(iso: string) {
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso))
}

const PAGE_SIZE = 20

const TEMPLATE_LABELS: Record<string, string> = {
  welcome: 'Welcome',
  payment_status: 'Payment Status',
  document_expiring_soon: 'Doc Expiry',
  doc_expiry: 'Doc Expiry',
  abo_verification_result: 'ABO Verification',
  trip_registration_status: 'Trip Registration',
  event_role_request_result: 'Event Role',
  trip_registration_cancelled: 'Trip Cancelled',
}

// ── Component ─────────────────────────────────────────────────────────────────

export function EmailLogTable() {
  const qc = useQueryClient()
  const [statusFilter, setStatusFilter] = useState<'all' | 'sent' | 'failed' | 'pending' | 'bounced'>('all')
  const [templateFilter, setTemplateFilter] = useState('all')
  const [page, setPage] = useState(0)
  const [retryingId, setRetryingId] = useState<string | null>(null)
  const [retryError, setRetryError] = useState<string | null>(null)

  const params = new URLSearchParams({
    page: String(page),
    pageSize: String(PAGE_SIZE),
    ...(statusFilter !== 'all' && { status: statusFilter }),
    ...(templateFilter !== 'all' && { template: templateFilter }),
  })

  const { data, isLoading } = useQuery<LogsResponse>({
    queryKey: ['email-log', statusFilter, templateFilter, page],
    queryFn: () => fetchJson<LogsResponse>(`/api/admin/email-log?${params}`),
    staleTime: 30_000,
  })

  const rows = data?.rows ?? []
  const total = data?.total ?? 0
  const totalPages = Math.ceil(total / PAGE_SIZE)

  const retryMutation = useMutation({
    mutationFn: (id: string) =>
      fetch(`/api/admin/settings/email/retry/${id}`, { method: 'POST' }).then(async r => {
        if (!r.ok) throw new Error((await r.json()).error ?? 'Retry failed')
        return r.json()
      }),
    onMutate: (id) => { setRetryingId(id); setRetryError(null) },
    onSettled: () => setRetryingId(null),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['email-log'] }),
    onError: (e: Error) => setRetryError(e.message),
  })

  const STATUS_FILTERS = [
    { key: 'all' as const, labelKey: 'admin.settings.emailLog.filter.all' as const },
    { key: 'sent' as const, labelKey: 'admin.settings.emailLog.filter.sent' as const },
    { key: 'failed' as const, labelKey: 'admin.settings.emailLog.filter.failed' as const },
    { key: 'pending' as const, labelKey: 'admin.settings.emailLog.filter.pending' as const },
    { key: 'bounced' as const, labelKey: 'admin.settings.emailLog.filter.bounced' as const },
  ]

  return (
    <div className="bg-[var(--bg-card)] rounded-container border border-[var(--border-default)] p-5 w-full shadow-sm flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold text-[var(--text-primary)] tracking-tight">
          {t('admin.settings.emailLog.title', 'en')}
        </h2>
        <p className="text-xs text-[var(--text-secondary)]">
          {t('admin.settings.emailLog.desc', 'en')}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1.5">
          {STATUS_FILTERS.map(s => (
            <button
              key={s.key}
              onClick={() => { setStatusFilter(s.key); setPage(0) }}
              className="px-3 py-1 rounded-control text-xs font-semibold capitalize transition-all"
              style={{
                backgroundColor: statusFilter === s.key ? 'var(--text-primary)' : 'var(--hover-surface)',
                color: statusFilter === s.key ? 'var(--bg-card)' : 'var(--text-secondary)',
              }}
            >
              {t(s.labelKey, 'en')}
            </button>
          ))}
        </div>

        <select
          value={templateFilter}
          onChange={e => { setTemplateFilter(e.target.value); setPage(0) }}
          className="ml-auto text-xs border rounded-lg px-2.5 py-1.5 h-8"
          style={{
            borderColor: 'var(--border-default)',
            backgroundColor: 'var(--bg-card)',
            color: 'var(--text-primary)',
          }}
        >
          <option value="all">{t('admin.settings.emailLog.allTemplates', 'en')}</option>
          {Object.entries(TEMPLATE_LABELS).map(([id, label]) => (
            <option key={id} value={id}>{label}</option>
          ))}
        </select>
      </div>

      {data?.tracking_ok === false && (
        <p data-testid="email-log-tracking-off" className="text-xs px-3 py-2 rounded-container bg-status-pending-bg text-status-pending-fg">
          {t('admin.settings.emailLog.delivery.trackingOff', 'en')}
        </p>
      )}

      {retryError && (
        <p className="text-xs px-3 py-2 rounded-container bg-status-alert-bg text-status-alert-fg border border-status-alert-fg/30">
          {t('admin.settings.emailLog.retryError', 'en')} {retryError}
        </p>
      )}

      {isLoading ? (
        <div className="space-y-2">
          {[...Array(5)].map((_, i) => (
            <div key={i} className="h-14 rounded-container animate-pulse" style={{ backgroundColor: 'var(--hover-surface)' }} />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <p className="text-sm text-[var(--text-secondary)] py-4 text-center">{t('admin.settings.emailLog.empty', 'en')}</p>
      ) : (
        <div className="rounded-container border overflow-hidden" style={{ borderColor: 'var(--border-default)' }}>
          <div
            className="hidden md:grid grid-cols-[1fr_1fr_1fr_auto_auto_auto] gap-4 px-4 py-2.5 text-[10px] font-semibold uppercase tracking-widest"
            style={{ backgroundColor: 'var(--bg-card-raised)', color: 'var(--text-tertiary)', borderBottom: '1px solid var(--border-default)' }}
          >
            <span>{t('admin.settings.emailLog.col.template', 'en')}</span>
            <span>{t('admin.settings.emailLog.col.recipient', 'en')}</span>
            <span>{t('admin.settings.emailLog.col.sentAt', 'en')}</span>
            <span>{t('admin.settings.emailLog.col.status', 'en')}</span>
            <span>{t('admin.settings.emailLog.col.delivery', 'en')}</span>
            <span></span>
          </div>

          {rows.map((row, i) => {
            const pill = statusPill(row.status)
            return (
              <div
                key={row.id}
                className="px-4 py-3 flex flex-col md:grid md:grid-cols-[1fr_1fr_1fr_auto_auto_auto] md:items-center gap-2 md:gap-4"
                style={{ borderTop: i > 0 ? '1px solid var(--border-default)' : 'none' }}
              >
                <div className="flex flex-col gap-0.5">
                  <span className="text-xs font-medium text-[var(--text-primary)]">
                    {TEMPLATE_LABELS[row.template] ?? row.template}
                  </span>
                  {row.error && (
                    <span className="text-[10px] text-status-alert-fg leading-tight line-clamp-2">{row.error}</span>
                  )}
                </div>
                <span className="text-xs text-[var(--text-secondary)] truncate">{row.recipient}</span>
                <span className="text-xs text-[var(--text-tertiary)]">
                  {row.sent_at ? formatDate(row.sent_at) : formatDate(row.created_at)}
                </span>
                <span
                  className="text-[10px] font-semibold px-2.5 py-0.5 rounded-control whitespace-nowrap w-fit"
                  style={{ backgroundColor: pill.bg, color: pill.color }}
                >
                  {row.status}
                </span>
                <DeliveryCell row={row} />
                <div className="flex justify-end">
                  {row.can_retry && (
                    <button
                      disabled={retryingId === row.id}
                      onClick={() => retryMutation.mutate(row.id)}
                      className="text-xs font-semibold px-3 py-1 rounded-lg border transition-colors hover:bg-hover-surface disabled:opacity-40"
                      style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
                    >
                      {retryingId === row.id ? t('admin.settings.emailLog.btn.retrying', 'en') : t('admin.settings.emailLog.btn.retry', 'en')}
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-between pt-2">
          <span className="text-xs text-[var(--text-tertiary)]">
            {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)} of {total}
          </span>
          <div className="flex gap-2">
            <button
              disabled={page === 0}
              onClick={() => setPage(p => p - 1)}
              className="px-3 py-1.5 text-xs font-semibold rounded-lg border disabled:opacity-40 transition-colors hover:bg-hover-surface"
              style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
            >
              {t('admin.settings.emailLog.pagination.prev', 'en')}
            </button>
            <button
              disabled={page >= totalPages - 1}
              onClick={() => setPage(p => p + 1)}
              className="px-3 py-1.5 text-xs font-semibold rounded-lg border disabled:opacity-40 transition-colors hover:bg-hover-surface"
              style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
            >
              {t('admin.settings.emailLog.pagination.next', 'en')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

/** 2612-DEV-960: what the Resend webhook said about this email, if anything. */
function DeliveryCell({ row }: { row: Pick<EmailLogRow, 'delivered_at' | 'bounced_at'> }) {
  if (row.bounced_at) {
    return (
      <span data-testid="delivery-bounced" className="text-[10px] font-semibold px-2.5 py-0.5 rounded-control whitespace-nowrap w-fit"
        style={{ backgroundColor: 'var(--status-alert-bg)', color: 'var(--status-alert-fg)' }}>
        {t('admin.settings.emailLog.delivery.bounced', 'en')} · {formatDateTime(row.bounced_at)}
      </span>
    )
  }
  if (row.delivered_at) {
    return (
      <span data-testid="delivery-delivered" className="text-[10px] font-semibold whitespace-nowrap" style={{ color: 'var(--status-success-fg)' }}>
        {t('admin.settings.emailLog.delivery.delivered', 'en')} · {formatDateTime(row.delivered_at)}
      </span>
    )
  }
  return <span className="text-xs text-[var(--text-tertiary)]">—</span>
}

