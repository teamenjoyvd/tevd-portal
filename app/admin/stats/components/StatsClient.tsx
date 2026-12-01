'use client'

import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { apiClient } from '@/lib/apiClient'
import { useLanguage } from '@/lib/hooks/useLanguage'
import type { TranslationKey } from '@/lib/i18n'
import { formatCurrency, formatDate } from '@/lib/format'
import { groupStats, rate, totals, type EventStat, type Group, type SharerStat, type StatRow } from '@/lib/stats'

type View = Group | 'sharers'
const VIEWS: View[] = ['event', 'series', 'week', 'sharers']
type Data = { from: string; to: string; events: EventStat[]; sharers: SharerStat[]; prepaid_cents: number }

const pct = (r: number | null) => (r === null ? '—' : `${Math.round(r * 100)}%`)
const euro = (cents: number) => formatCurrency(cents / 100)
const weekDate = (monday: string) => formatDate(`${monday}T12:00:00Z`)

/**
 * The statistics page (2612-DEV-940). The API returns one row per event; this
 * groups them (lib/stats), so a series or a week is always the sum of its
 * events. Tables from md up; cards below, for 390px.
 */
export function StatsClient() {
  const { t } = useLanguage()
  const [view, setView] = useState<View>('event')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const qs = new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) }).toString()
  const { data, isLoading, isError } = useQuery<Data>({
    queryKey: ['admin-stats', from, to],
    queryFn: () => apiClient(`/api/admin/stats${qs ? `?${qs}` : ''}`),
  })

  const rows = useMemo(() => (data && view !== 'sharers' ? groupStats(data.events, view) : []), [data, view])
  const all = useMemo(() => totals(groupStats(data?.events ?? [], 'event')), [data])
  const csv = `/api/admin/stats?${new URLSearchParams({ from: data?.from ?? '', to: data?.to ?? '', view, format: 'csv' }).toString()}`
  const label = (r: StatRow) => (view === 'week' ? t('admin.stats.weekOf').replace('{{date}}', weekDate(r.label)) : r.label)

  const inputStyle = { borderColor: 'var(--border-default)', color: 'var(--text-primary)', backgroundColor: 'var(--bg-card)' }

  return (
    <section className="space-y-4" aria-labelledby="stats-title">
      <h1 id="stats-title" className="text-lg md:text-xl font-semibold" style={{ color: 'var(--text-primary)' }}>{t('admin.stats.title')}</h1>

      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col text-xs gap-1" style={{ color: 'var(--text-secondary)' }}>
          {t('admin.stats.from')}
          <input type="date" value={from || data?.from || ''} onChange={(e) => setFrom(e.target.value)}
            className="border rounded-xl px-3 py-2 text-base sm:text-sm" style={inputStyle} />
        </label>
        <label className="flex flex-col text-xs gap-1" style={{ color: 'var(--text-secondary)' }}>
          {t('admin.stats.to')}
          <input type="date" value={to || data?.to || ''} onChange={(e) => setTo(e.target.value)}
            className="border rounded-xl px-3 py-2 text-base sm:text-sm" style={inputStyle} />
        </label>
        {data && (
          <a href={csv} download className="inline-flex items-center rounded-xl px-3 text-xs font-semibold border"
            style={{ minHeight: 40, ...inputStyle }} data-testid="stats-csv">
            {t('admin.stats.csv')}
          </a>
        )}
      </div>

      {isLoading && <div className="h-40 rounded-container animate-pulse" style={{ backgroundColor: 'var(--skeleton-base)' }} />}
      {isError && <p className="text-sm" style={{ color: 'var(--status-alert-fg)' }}>{t('admin.stats.error')}</p>}

      {data && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-2" data-testid="stats-tiles">
            <Tile label={t('admin.stats.col.registered')} value={String(all.registered)} />
            <Tile label={t('admin.stats.col.participated')} value={`${all.participated} · ${pct(rate(all.participated, all.registered))}`} />
            <Tile label={t('admin.stats.noShowRate')} value={pct(rate(all.no_show, all.finished_registered))} hint={t('admin.stats.noShowHint')} />
            <Tile label={t('admin.stats.col.revenue')} value={euro(all.revenue_cents)} />
            <Tile label={t('admin.stats.prepaid')} value={euro(data.prepaid_cents)} />
          </div>

          <div className="flex gap-1.5 overflow-x-auto" role="group">
            {VIEWS.map((v) => (
              <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}
                className={`flex-shrink-0 rounded-xl px-3 text-xs font-semibold border ${view === v ? 'text-on-accent' : ''}`}
                style={{ minHeight: 40, borderColor: view === v ? 'var(--brand-forest)' : 'var(--border-default)', backgroundColor: view === v ? 'var(--brand-forest)' : 'var(--bg-card)', color: view === v ? undefined : 'var(--text-primary)' }}>
                {t(`admin.stats.view.${v}` as TranslationKey)}
              </button>
            ))}
          </div>

          {view === 'sharers'
            ? <SharerList sharers={data.sharers} />
            : rows.length === 0
              ? <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>{t('admin.stats.empty')}</p>
              : <StatList rows={rows} label={label} showDate={view === 'event'} />}
        </>
      )}
    </section>
  )
}

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl px-3 py-2 flex flex-col gap-0.5" style={{ backgroundColor: 'var(--bg-card-raised)' }} title={hint}>
      <span className="text-lg font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>{value}</span>
      <span className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>{label}</span>
    </div>
  )
}

const COLS: { key: TranslationKey; get: (r: StatRow) => string }[] = [
  { key: 'admin.stats.col.events', get: (r) => String(r.events) },
  { key: 'admin.stats.col.registered', get: (r) => String(r.registered) },
  { key: 'admin.stats.col.online', get: (r) => String(r.online) },
  { key: 'admin.stats.col.inPerson', get: (r) => String(r.in_person) },
  { key: 'admin.stats.col.inMeeting', get: (r) => String(r.in_meeting) },
  { key: 'admin.stats.col.participated', get: (r) => `${r.participated} · ${pct(rate(r.participated, r.registered))}` },
  { key: 'admin.stats.col.noShow', get: (r) => (r.no_show === null ? '—' : `${r.no_show} · ${pct(rate(r.no_show, r.finished_registered))}`) },
  { key: 'admin.stats.col.visitors', get: (r) => String(r.link_visitors) },
  { key: 'admin.stats.col.revenue', get: (r) => euro(r.revenue_cents) },
]

function StatList({ rows, label, showDate }: { rows: StatRow[]; label: (r: StatRow) => string; showDate: boolean }) {
  const { t } = useLanguage()
  const cell = 'px-3 py-2 text-right tabular-nums whitespace-nowrap'
  return (
    <>
      <div className="md:hidden space-y-2" data-testid="stats-cards">
        {rows.map((r) => (
          <div key={r.key} className="rounded-container border p-3 space-y-2" style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-card)' }}>
            <div>
              <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{label(r)}</p>
              {showDate && <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{formatDate(r.start_time)}</p>}
            </div>
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
              {COLS.map((c) => (
                <div key={c.key} className="flex justify-between gap-2">
                  <dt style={{ color: 'var(--text-secondary)' }}>{t(c.key)}</dt>
                  <dd className="tabular-nums font-semibold" style={{ color: 'var(--text-primary)' }}>{c.get(r)}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
      <div className="hidden md:block overflow-x-auto rounded-container border" style={{ borderColor: 'var(--border-default)' }}>
        <table className="w-full text-sm" data-testid="stats-table">
          <thead style={{ backgroundColor: 'var(--bg-card-raised)' }}>
            <tr>
              <th className="px-3 py-2 text-left" />
              {COLS.map((c) => <th key={c.key} className="px-3 py-2 text-right text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>{t(c.key)}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} style={{ borderTop: '1px solid var(--border-default)', color: 'var(--text-primary)' }}>
                <td className="px-3 py-2">
                  <span className="font-semibold">{label(r)}</span>
                  {showDate && <span className="block text-xs" style={{ color: 'var(--text-secondary)' }}>{formatDate(r.start_time)}</span>}
                </td>
                {COLS.map((c) => <td key={c.key} className={cell}>{c.get(r)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

function SharerList({ sharers }: { sharers: SharerStat[] }) {
  const { t } = useLanguage()
  if (sharers.length === 0) return <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>{t('admin.stats.empty')}</p>
  return (
    <ol className="space-y-2" data-testid="stats-sharers">
      {sharers.map((s, i) => (
        <li key={s.profile_id} className="rounded-container border p-3 flex flex-wrap items-center gap-x-4 gap-y-1"
          style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-card)' }}>
          <span className="text-sm font-semibold flex-1 min-w-[140px]" style={{ color: 'var(--text-primary)' }}>{i + 1}. {s.name ?? '—'}</span>
          <span className="text-xs tabular-nums" style={{ color: 'var(--text-secondary)' }}>
            {t('admin.stats.sharerLine')
              .replace('{{links}}', String(s.links)).replace('{{visitors}}', String(s.visitors))
              .replace('{{registered}}', String(s.registered)).replace('{{regRate}}', pct(rate(s.registered, s.visitors)))
              .replace('{{participated}}', String(s.participated)).replace('{{partRate}}', pct(rate(s.participated, s.registered)))}
          </span>
        </li>
      ))}
    </ol>
  )
}
