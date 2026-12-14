'use client'

import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { apiClient } from '@/lib/apiClient'
import { useLanguage } from '@/lib/hooks/useLanguage'
import type { TranslationKey } from '@/lib/i18n'
import { formatDate, formatDateTime } from '@/lib/format'
import type { Funnel } from '@/lib/bp-journey'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { BpLeadDrawer } from './BpLeadDrawer'

type Overview = {
  sessions: { id: string; title: string; start_time: string }[]
  owners: { id: string; name: string }[]
  report: null | {
    funnel: Funnel
    failures: { reason: string; count: number; rows: { at: string; lead: { id: string; email: string; name: string | null } | null }[] }[]
  }
}
export type Lead = {
  id: string; email: string; name: string | null; first_source: string; first_seen_at: string; last_seen_at: string
  member_profile_id: string | null; owner_id: string | null; owner_name: string | null
}

const STAGES: [keyof Funnel, TranslationKey][] = [
  ['opened', 'admin.bp.stage.opened'],
  ['formStarted', 'admin.bp.stage.formStarted'],
  ['submitted', 'admin.bp.stage.submitted'],
  ['registered', 'admin.bp.stage.registered'],
  ['joinPressed', 'admin.bp.stage.joinPressed'],
  ['inMeeting', 'admin.bp.stage.inMeeting'],
]

const card = { backgroundColor: 'var(--bg-card)', border: '1px solid var(--border-default)' }
const muted = { color: 'var(--text-secondary)' }
const strong = { color: 'var(--text-primary)' }
const inputClass = 'rounded-control px-3 py-2 text-sm border min-h-11 w-full'
const inputStyle = { borderColor: 'var(--border-default)', color: 'var(--text-primary)', backgroundColor: 'var(--bg-card)' }

/** The admin /bp page (ADR-024, 2612-DEV-1028). Cards only, so it reads the same at 390px and on a desk. */
export function BpAdminClient() {
  const { t } = useLanguage()
  const qc = useQueryClient()
  const [picked, setPicked] = useState<string | null>(null)
  const [now] = useState(() => Date.now())
  const [q, setQ] = useState('')
  const [search, setSearch] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [openReason, setOpenReason] = useState<string | null>(null)
  const [before, setBefore] = useState('')

  useEffect(() => {
    const timer = setTimeout(() => setSearch(q.trim()), 300)
    return () => clearTimeout(timer)
  }, [q])

  const overview = useQuery<Overview>({ queryKey: ['admin-bp'], queryFn: () => apiClient('/api/admin/bp') })
  const sessions = overview.data?.sessions ?? []
  // The latest Monday that has started, else the earliest coming one.
  const started = sessions.filter((s) => Date.parse(s.start_time) <= now)
  const event = picked ?? started[0]?.id ?? sessions.at(-1)?.id ?? null
  const reportQuery = useQuery<Overview>({
    queryKey: ['admin-bp', event],
    queryFn: () => apiClient(`/api/admin/bp?event=${event}`),
    enabled: event !== null,
  })

  const leads = useQuery<{ leads: Lead[] }>({
    queryKey: ['admin-bp-leads', search],
    queryFn: () => apiClient(`/api/admin/bp/leads${search ? `?q=${encodeURIComponent(search)}` : ''}`),
  })

  async function purgeOld() {
    try {
      const r = await apiClient<{ deleted: number }>('/api/admin/bp/purge', { method: 'POST', body: JSON.stringify({ before }) })
      toast.success(t('admin.bp.purgedOld').replace('{{n}}', String(r.deleted)))
      void qc.invalidateQueries({ queryKey: ['admin-bp'] })
    } catch {
      toast.error(t('admin.bp.failed'))
    }
  }

  const report = reportQuery.data?.report ?? null
  const top = report?.funnel.opened ?? 0

  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-2xl font-semibold" style={strong}>{t('admin.bp.title')}</h1>
        <p className="text-sm mt-1" style={muted}>{t('admin.bp.intro')}</p>
      </header>

      {(overview.isError || reportQuery.isError) && <p role="alert" className="text-sm" style={{ color: 'var(--status-alert-fg)' }}>{t('admin.bp.error')}</p>}

      <section className="rounded-container p-4 space-y-4" style={card}>
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
          <h2 className="font-semibold" style={strong}>{t('admin.bp.funnel')}</h2>
          {sessions.length === 0 && !overview.isLoading ? (
            <p className="text-sm" style={muted}>{t('admin.bp.noSessions')}</p>
          ) : (
            <Select value={event ?? undefined} onValueChange={setPicked}>
              <SelectTrigger className="w-full sm:w-72 min-h-11" aria-label={t('admin.bp.session')} data-testid="bp-admin-session">
                <SelectValue placeholder={t('admin.bp.session')} />
              </SelectTrigger>
              <SelectContent>
                {sessions.map((s) => <SelectItem key={s.id} value={s.id}>{formatDate(s.start_time)} · {s.title}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
        </div>
        {report && (
          <ul className="space-y-2" data-testid="bp-admin-funnel">
            {STAGES.map(([key, label]) => {
              const n = report.funnel[key]
              return (
                <li key={key} className="text-sm">
                  <div className="flex justify-between" style={strong}><span>{t(label)}</span><span className="font-semibold">{n}</span></div>
                  <div className="h-2 rounded-control mt-1" style={{ backgroundColor: 'var(--bg-global)' }}>
                    <div className="h-2 rounded-control" style={{ width: `${top === 0 ? 0 : Math.min(100, (n / top) * 100)}%`, backgroundColor: 'var(--brand-crimson)' }} />
                  </div>
                </li>
              )
            })}
            <li className="text-xs pt-1" style={muted}>{t('admin.bp.minutes').replace('{{n}}', String(report.funnel.minutes))}</li>
          </ul>
        )}
      </section>

      <section className="rounded-container p-4 space-y-3" style={card} data-testid="bp-admin-failures">
        <h2 className="font-semibold" style={strong}>{t('admin.bp.failures')}</h2>
        {report && report.failures.length === 0 && <p className="text-sm" style={muted}>{t('admin.bp.noFailures')}</p>}
        {report?.failures.map((f) => (
          <div key={f.reason} className="border-t pt-2" style={{ borderColor: 'var(--border-default)' }}>
            <button type="button" className="w-full flex justify-between items-center text-sm min-h-11" style={strong}
              aria-expanded={openReason === f.reason} onClick={() => setOpenReason(openReason === f.reason ? null : f.reason)}>
              <span className="font-mono break-all text-left">{f.reason}</span>
              <span className="font-semibold ml-3">{f.count} · {t(openReason === f.reason ? 'admin.bp.hide' : 'admin.bp.show')}</span>
            </button>
            {openReason === f.reason && (
              <ul className="space-y-1 text-xs pb-2">
                {f.rows.map((r, i) => (
                  <li key={i} className="flex justify-between gap-2" style={muted}>
                    <span>{formatDateTime(r.at)}</span>
                    {r.lead
                      ? <button type="button" className="underline truncate" style={strong} onClick={() => setOpen(r.lead!.id)}>{r.lead.name ?? r.lead.email}</button>
                      : <span>{t('admin.bp.anonymous')}</span>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </section>

      <section className="rounded-container p-4 space-y-3" style={card}>
        <h2 className="font-semibold" style={strong}>{t('admin.bp.leads')}</h2>
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('admin.bp.search')}
          aria-label={t('admin.bp.search')} className={inputClass} style={inputStyle} />
        {leads.data?.leads.length === 0 && <p className="text-sm" style={muted}>{t('admin.bp.noLeads')}</p>}
        <ul className="space-y-2" data-testid="bp-admin-leads">
          {leads.data?.leads.map((l) => (
            <li key={l.id}>
              <button type="button" onClick={() => setOpen(l.id)} className="w-full text-left rounded-container p-3 border min-h-11"
                style={{ borderColor: 'var(--border-default)' }}>
                <span className="block text-sm font-semibold truncate" style={strong}>{l.name ?? l.email}</span>
                <span className="block text-xs truncate" style={muted}>{l.email}</span>
                <span className="block text-xs mt-1" style={muted}>
                  {t('admin.bp.owner')}: {l.owner_name ?? t('admin.bp.noOwner')} · {t(l.first_source === 'direct' ? 'admin.bp.direct' : 'admin.bp.viaLink')}
                  {l.member_profile_id ? ` · ${t('admin.bp.member')}` : ''}
                  {' · '}{t('admin.bp.lastSeen').replace('{{date}}', formatDate(l.last_seen_at))}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-container p-4 space-y-3" style={card}>
        <h2 className="font-semibold" style={strong}>{t('admin.bp.purgeOld')}</h2>
        <div className="flex flex-col sm:flex-row gap-2 sm:items-end">
          <label className="text-sm flex-1" style={muted}>
            {t('admin.bp.purgeBefore')}
            <input type="date" value={before} onChange={(e) => setBefore(e.target.value)} className={inputClass} style={inputStyle} />
          </label>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <button type="button" disabled={before === ''} className="rounded-control px-4 py-2 text-sm font-semibold min-h-11 border disabled:opacity-40"
                style={{ borderColor: 'var(--status-alert-fg)', color: 'var(--status-alert-fg)' }}>{t('admin.bp.purgeOld')}</button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t('admin.bp.purgeOld')}</AlertDialogTitle>
                <AlertDialogDescription>{t('admin.bp.purgeOldConfirm')}</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{t('admin.bp.cancel')}</AlertDialogCancel>
                <AlertDialogAction onClick={() => void purgeOld()}>{t('admin.bp.purgeOld')}</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </section>

      <BpLeadDrawer leadId={open} owners={overview.data?.owners ?? []} onClose={() => setOpen(null)} />
    </div>
  )
}
