'use client'

import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@/components/ui/select'
import { ApiError } from '@/lib/api-error'
import { formatCurrency, formatDateTime } from '@/lib/format'
import { useLanguage } from '@/lib/hooks/useLanguage'
import type { TranslationKey } from '@/lib/i18n'
import { fetchJson } from '@/lib/utils/fetchJson'
import type { ZoomSeriesOption, ZoomWebinarOption } from '@/app/api/admin/zoom/series/route'

export type ZoomSeriesOptions = {
  configured: boolean
  series: ZoomSeriesOption[]
  webinars: ZoomWebinarOption[]
  webinars_error: string | null
}

type LinkResult = {
  created: number
  merged: number
  updated: number
  future: number
  vanished: { id: string; title: string; start_time: string }[]
}

/** Must match DEFAULT_PRICE_CENTS in lib/server/zoom/sessions.ts (ADR-020). */
const DEFAULT_PRICE_EUR = 5
const ONE_OFF = 5
const NO_SERIES = '__none'
const NEW_SERIES = '__new'
const SERIES_KEY = /^[a-z0-9][a-z0-9-]{1,29}$/

const EVENT_TYPES = [
  ['hybrid', 'admin.zoom.type.hybrid'],
  ['online', 'admin.zoom.type.online'],
  ['in-person', 'admin.zoom.type.inPerson'],
] as const satisfies readonly (readonly [string, TranslationKey])[]
const ERROR_KEYS: Record<string, TranslationKey> = {
  not_recurring: 'admin.zoom.error.notRecurring',
  wrong_settings: 'admin.zoom.error.wrongSettings',
  has_registrants: 'admin.zoom.error.hasRegistrants',
  other_series: 'admin.zoom.error.otherSeries',
  needs_series: 'admin.zoom.error.needsSeries',
  not_allowed: 'admin.zoom.error.notAllowed',
  not_found: 'admin.zoom.error.notFound',
  invalid_input: 'admin.zoom.error.input',
}

const INPUT_CLASS = 'w-full border rounded-xl px-3 py-2.5 text-sm'
const INPUT_STYLE = {
  borderColor: 'var(--border-default)',
  color: 'var(--text-primary)',
  backgroundColor: 'var(--bg-card)',
}

const capacity = (value: string) => (value === '' ? null : Number(value))

export function LinkZoomSeriesForm({ options, onClose, initialWebinarId = '' }: { options: ZoomSeriesOptions | undefined; onClose: () => void; initialWebinarId?: string }) {
  const { t } = useLanguage()
  const queryClient = useQueryClient()
  const webinars = options?.webinars ?? []
  const series = options?.series ?? []
  const [webinarId, setWebinarId] = useState(initialWebinarId)
  const [manualId, setManualId] = useState('')
  const [seriesChoice, setSeriesChoice] = useState('')
  const [newKey, setNewKey] = useState('')
  const [eventType, setEventType] = useState<string>('hybrid')
  const [inPerson, setInPerson] = useState('')
  const [online, setOnline] = useState('100')

  const picked = webinars.find((w) => w.id === webinarId)
  // Typed by hand, the type is unknown until Zoom answers, so "one-off" is a choice.
  const oneOff = picked?.type === ONE_OFF
  const zoomId = picked ? picked.id : manualId.trim()
  const seriesKey = oneOff || seriesChoice === NO_SERIES ? null : seriesChoice === NEW_SERIES ? newKey.trim() : seriesChoice

  const link = useMutation({
    mutationFn: () =>
      fetchJson<LinkResult>('/api/admin/zoom/series', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          series_key: seriesKey,
          zoom_id: zoomId,
          event_type: eventType,
          in_person_capacity: capacity(inPerson),
          online_capacity: capacity(online),
        }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin-calendar'] })
      queryClient.invalidateQueries({ queryKey: ['admin-zoom-series'] })
    },
  })

  const errorKey = (error: unknown): TranslationKey =>
    (error instanceof ApiError && error.code !== undefined ? ERROR_KEYS[error.code] : undefined) ?? 'admin.zoom.error'

  if (link.data) {
    return (
      <div className="space-y-4" role="status">
        <p className="text-sm" style={{ color: 'var(--text-primary)' }}>
          {t('admin.zoom.done')
            .replace('{{created}}', String(link.data.created))
            .replace('{{merged}}', String(link.data.merged))
            .replace('{{updated}}', String(link.data.updated))
            .replace('{{future}}', String(link.data.future))}
        </p>
        {link.data.vanished.length > 0 && (
          <div className="text-sm space-y-1" style={{ color: 'var(--status-alert-fg)' }}>
            <p>{t('admin.zoom.vanished')}</p>
            <ul className="list-disc pl-5">
              {link.data.vanished.map((v) => <li key={v.id}>{v.title} · {formatDateTime(v.start_time)}</li>)}
            </ul>
          </div>
        )}
      </div>
    )
  }

  const incomplete =
    zoomId === '' ||
    (!oneOff && seriesChoice === '') ||
    (!oneOff && seriesChoice === NEW_SERIES && !SERIES_KEY.test(newKey.trim()))
  const label = (htmlFor: string, key: TranslationKey) => (
    <label htmlFor={htmlFor} className="text-xs mb-1 block" style={{ color: 'var(--text-secondary)' }}>{t(key)}</label>
  )
  const webinarLabel = (w: ZoomWebinarOption) =>
    [
      w.topic,
      w.start_time === null ? null : formatDateTime(w.start_time),
      w.type === ONE_OFF ? null : t('admin.zoom.recurringTag'),
      w.linked === null ? null : t('admin.zoom.linked'),
    ]
      .filter((part) => part !== null)
      .join(' · ')

  const pickWebinar = (id: string) => {
    setWebinarId(id)
    const w = webinars.find((x) => x.id === id)
    // Relinking a linked series keeps its key; importSeries refuses another one.
    if (w?.linked) setSeriesChoice(w.linked)
    else if (w?.type === ONE_OFF) setSeriesChoice('')
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        if (!incomplete && !link.isPending) link.mutate()
      }}
    >
      <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>{t('admin.zoom.intro')}</p>
      <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
        {t('admin.zoom.price').replace('{{price}}', formatCurrency(DEFAULT_PRICE_EUR))}
      </p>

      {webinars.length > 0 ? (
        <div>
          {label('zoom-webinar', 'admin.zoom.webinar')}
          <Select value={webinarId} onValueChange={pickWebinar}>
            <SelectTrigger id="zoom-webinar" className="min-w-0"><SelectValue placeholder={t('admin.zoom.pickWebinar')} /></SelectTrigger>
            <SelectContent>
              {webinars.map((w) => <SelectItem key={w.id} value={w.id}>{webinarLabel(w)}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      ) : (
        <div>
          {options?.configured && (
            <p className="text-sm mb-2" style={{ color: 'var(--text-secondary)' }}>
              {t(options.webinars_error === null ? 'admin.zoom.noWebinars' : 'admin.zoom.listFailed')}
            </p>
          )}
          {label('zoom-id', 'admin.zoom.id')}
          <input id="zoom-id" required inputMode="numeric" maxLength={20} value={manualId}
            onChange={(e) => setManualId(e.target.value)} className={INPUT_CLASS} style={INPUT_STYLE} />
        </div>
      )}

      {!oneOff && (
        <div>
          {label('zoom-series', 'admin.zoom.series')}
          <Select value={seriesChoice} onValueChange={setSeriesChoice}>
            <SelectTrigger id="zoom-series"><SelectValue placeholder={t('admin.zoom.pickSeries')} /></SelectTrigger>
            <SelectContent>
              {picked === undefined && <SelectItem value={NO_SERIES}>{t('admin.zoom.oneOff')}</SelectItem>}
              {series.map((s) => <SelectItem key={s.key} value={s.key}>{s.label === s.key ? s.key : `${s.label} (${s.key})`}</SelectItem>)}
              <SelectItem value={NEW_SERIES}>{t('admin.zoom.newSeries')}</SelectItem>
            </SelectContent>
          </Select>
          {seriesChoice === NEW_SERIES && (
            <div className="mt-3">
              {label('zoom-new-series', 'admin.zoom.newSeriesKey')}
              <input id="zoom-new-series" required maxLength={30} pattern="[a-z0-9][a-z0-9\-]{1,29}" value={newKey}
                onChange={(e) => setNewKey(e.target.value.toLowerCase())} className={INPUT_CLASS} style={INPUT_STYLE} />
            </div>
          )}
        </div>
      )}

      <div>
        {label('zoom-type', 'admin.zoom.type')}
        <Select value={eventType} onValueChange={setEventType}>
          <SelectTrigger id="zoom-type"><SelectValue /></SelectTrigger>
          <SelectContent>
            {EVENT_TYPES.map(([value, key]) => <SelectItem key={value} value={value}>{t(key)}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          {label('zoom-in-person', 'admin.zoom.inPersonCapacity')}
          <input id="zoom-in-person" type="number" min={0} step={1} value={inPerson}
            onChange={(e) => setInPerson(e.target.value)} className={INPUT_CLASS} style={INPUT_STYLE} />
        </div>
        <div>
          {label('zoom-online', 'admin.zoom.onlineCapacity')}
          <input id="zoom-online" type="number" min={0} max={100} step={1} value={online}
            onChange={(e) => setOnline(e.target.value)} className={INPUT_CLASS} style={INPUT_STYLE} />
        </div>
      </div>
      {link.isError && (
        <p className="text-sm" style={{ color: 'var(--status-alert-fg)' }} role="alert">{t(errorKey(link.error))}</p>
      )}
      <div className="flex flex-col gap-3 pt-2 sm:flex-row">
        <button type="submit" disabled={link.isPending || incomplete}
          className="px-6 py-2.5 rounded-xl text-sm font-semibold text-on-accent disabled:opacity-40 hover:opacity-90 transition-opacity"
          style={{ backgroundColor: 'var(--brand-crimson)' }}>
          {link.isPending ? t('admin.zoom.saving') : t('admin.zoom.submit')}
        </button>
        <button type="button" onClick={onClose}
          className="px-6 py-2.5 rounded-xl text-sm font-semibold border transition-colors hover:bg-hover-surface"
          style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}>
          {t('admin.tickets.comp.cancel')}
        </button>
      </div>
    </form>
  )
}
