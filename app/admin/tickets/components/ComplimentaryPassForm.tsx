'use client'

import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Select, SelectTrigger, SelectValue, SelectContent, SelectGroup, SelectItem, SelectLabel } from '@/components/ui/select'
import { ApiError } from '@/lib/api-error'
import { formatDate, fromSofiaLocalInput, toSofiaLocalInput, todayInSofia } from '@/lib/format'
import { useLanguage } from '@/lib/hooks/useLanguage'
import type { TranslationKey } from '@/lib/i18n'
import type { CompTargets } from '@/lib/server/tickets/comp-targets'
import { fetchJson } from '@/lib/utils/fetchJson'

type IssuedPass = { id: string; unlock_code: string; holder_name: string; entries_total: number; expires_at: string }

/** Select values: an event id or a series key, kept apart by prefix. */
const EVENT = 'event:'
const SERIES = 'series:'
const SERIES_VALIDITY_DAYS = 60

/** A Sofia calendar day `days` after `day` (YYYY-MM-DD), for the date input. */
function addDays(day: string, days: number): string {
  const d = new Date(`${day}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

const INPUT_CLASS = 'w-full border rounded-xl px-3 py-2.5 text-sm'
const INPUT_STYLE = {
  borderColor: 'var(--border-default)',
  color: 'var(--text-primary)',
  backgroundColor: 'var(--bg-card)',
}

export function ComplimentaryPassForm({ targets, onClose }: { targets: CompTargets; onClose: () => void }) {
  const { t } = useLanguage()
  // 2611-DEV-869: what the pass is valid for; the server finds the product.
  const [target, setTarget] = useState('')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [entries, setEntries] = useState('1')
  const [expires, setExpires] = useState('')

  const issue = useMutation({
    mutationFn: () =>
      fetchJson<IssuedPass>('/api/admin/tickets/complimentary', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(target.startsWith(EVENT) ? { event_id: target.slice(EVENT.length) } : { series_key: target.slice(SERIES.length) }),
          name,
          email,
          entries: Number(entries),
          // Valid through the chosen Sofia day.
          expires_at: fromSofiaLocalInput(`${expires}T23:59`),
        }),
      }),
  })

  const choose = (value: string) => {
    setTarget(value)
    // Valid through the event's day, or a series' usual 60 days.
    const event = value.startsWith(EVENT) ? targets.events.find((e) => e.id === value.slice(EVENT.length)) : undefined
    setExpires(event ? toSofiaLocalInput(event.end_time).slice(0, 10) : addDays(todayInSofia(), SERIES_VALIDITY_DAYS))
  }

  const errorKey = (error: unknown): TranslationKey => {
    const code = error instanceof ApiError ? error.code : undefined
    if (code === 'invalid_input') return 'admin.tickets.comp.errorInput'
    if (code === 'not_found') return 'admin.tickets.comp.errorTarget'
    return 'admin.tickets.comp.error'
  }

  if (issue.data) {
    return (
      <div className="space-y-4" role="status">
        <p className="text-sm" style={{ color: 'var(--text-primary)' }}>{t('admin.tickets.comp.done')}</p>
        <p className="font-mono text-2xl font-semibold tracking-widest" style={{ color: 'var(--text-primary)' }}>
          {issue.data.unlock_code}
        </p>
        <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
          {t('admin.tickets.comp.holder')}: {issue.data.holder_name} · {t('admin.tickets.comp.entries')}:{' '}
          {issue.data.entries_total} · {t('admin.tickets.comp.expires')}: {formatDate(issue.data.expires_at)}
        </p>
      </div>
    )
  }

  const incomplete =
    target === '' || name.trim() === '' || email.trim() === '' || expires === '' || !(Number(entries) >= 1)

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        if (!incomplete && !issue.isPending) issue.mutate()
      }}
    >
      <div>
        <label htmlFor="comp-target" className="text-xs mb-1 block" style={{ color: 'var(--text-secondary)' }}>
          {t('admin.tickets.comp.validFor')}
        </label>
        <Select value={target} onValueChange={choose}>
          <SelectTrigger id="comp-target"><SelectValue placeholder={t('admin.tickets.comp.pickTarget')} /></SelectTrigger>
          <SelectContent>
            {targets.events.length > 0 && (
              <SelectGroup>
                <SelectLabel>{t('admin.tickets.comp.events')}</SelectLabel>
                {targets.events.map((e) => (
                  <SelectItem key={e.id} value={EVENT + e.id}>{`${e.title} · ${formatDate(e.start_time)}`}</SelectItem>
                ))}
              </SelectGroup>
            )}
            {targets.series.length > 0 && (
              <SelectGroup>
                <SelectLabel>{t('admin.tickets.comp.series')}</SelectLabel>
                {targets.series.map((s) => <SelectItem key={s.key} value={SERIES + s.key}>{s.label}</SelectItem>)}
              </SelectGroup>
            )}
          </SelectContent>
        </Select>
        {targets.events.length === 0 && targets.series.length === 0 && (
          <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>{t('admin.tickets.comp.nothing')}</p>
        )}
      </div>
      <div>
        <label htmlFor="comp-name" className="text-xs mb-1 block" style={{ color: 'var(--text-secondary)' }}>
          {t('admin.tickets.comp.name')}
        </label>
        <input id="comp-name" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)}
          className={INPUT_CLASS} style={INPUT_STYLE} />
      </div>
      <div>
        <label htmlFor="comp-email" className="text-xs mb-1 block" style={{ color: 'var(--text-secondary)' }}>
          {t('admin.tickets.comp.email')}
        </label>
        <input id="comp-email" type="email" required maxLength={320} value={email} onChange={(e) => setEmail(e.target.value)}
          className={INPUT_CLASS} style={INPUT_STYLE} />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label htmlFor="comp-entries" className="text-xs mb-1 block" style={{ color: 'var(--text-secondary)' }}>
            {t('admin.tickets.comp.entries')}
          </label>
          <input id="comp-entries" type="number" required min={1} max={100} step={1} value={entries}
            onChange={(e) => setEntries(e.target.value)} className={INPUT_CLASS} style={INPUT_STYLE} />
        </div>
        <div>
          <label htmlFor="comp-expires" className="text-xs mb-1 block" style={{ color: 'var(--text-secondary)' }}>
            {t('admin.tickets.comp.expires')}
          </label>
          <input id="comp-expires" type="date" required value={expires} onChange={(e) => setExpires(e.target.value)}
            className={INPUT_CLASS} style={INPUT_STYLE} />
        </div>
      </div>
      {issue.isError && (
        <p className="text-sm" style={{ color: 'var(--status-alert-fg)' }} role="alert">{t(errorKey(issue.error))}</p>
      )}
      <div className="flex flex-col gap-3 pt-2 sm:flex-row">
        <button
          type="submit"
          disabled={issue.isPending || incomplete}
          className="px-6 py-2.5 rounded-xl text-sm font-semibold text-on-accent disabled:opacity-40 hover:opacity-90 transition-opacity"
          style={{ backgroundColor: 'var(--brand-crimson)' }}
        >
          {issue.isPending ? t('admin.tickets.comp.saving') : t('admin.tickets.comp.submit')}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="px-6 py-2.5 rounded-xl text-sm font-semibold border transition-colors hover:bg-hover-surface"
          style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
        >
          {t('admin.tickets.comp.cancel')}
        </button>
      </div>
    </form>
  )
}
