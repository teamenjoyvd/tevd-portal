'use client'

import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/apiClient'
import { useLanguage } from '@/lib/hooks/useLanguage'
import type { TranslationKey } from '@/lib/i18n'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { EventRegistration } from '@/app/(dashboard)/calendar/components/popup/types'
import type { UnmatchedRow } from '@/app/api/admin/calendar/[id]/unmatched/route'

type Decision = { action: 'attach'; admissionId: string } | { action: 'walk_in' } | { action: 'ignore' }

const BUTTON = 'text-xs px-2.5 py-1.5 rounded border transition-colors hover:bg-hover-surface disabled:opacity-50'

/**
 * People Zoom's report lists that no registration matched (2612-DEV-936).
 * Shown only when there are some. Attaching adds their minutes to the chosen
 * person's place, so the roster above is refreshed too.
 */
export function UnmatchedParticipants({ eventId }: { eventId: string }) {
  const { t } = useLanguage()
  const qc = useQueryClient()
  const { data } = useQuery<{ rows: UnmatchedRow[] }>({
    queryKey: ['event-unmatched', eventId],
    queryFn: () => apiClient(`/api/admin/calendar/${eventId}/unmatched`),
  })
  // The same query the roster uses, so the choices are the people shown there.
  const { data: roster } = useQuery<{ registrations: EventRegistration[] }>({
    queryKey: ['event-registrations', eventId],
    queryFn: () => apiClient(`/api/events/${eventId}/registrations`),
  })
  const people = (roster?.registrations ?? []).filter(
    (r) => r.source === 'admission' && r.mode === 'online' && r.exit !== 'cancelled' && r.exit !== 'revoked',
  )

  const rows = data?.rows ?? []
  if (rows.length === 0) return null

  return (
    <section className="space-y-3" aria-labelledby="unmatched-title">
      <div className="space-y-1">
        <h2 id="unmatched-title" className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
          {t('admin.hub.unmatched.title')}
        </h2>
        <p className="text-xs md:text-sm" style={{ color: 'var(--text-secondary)' }}>{t('admin.hub.unmatched.hint')}</p>
      </div>
      <ul className="space-y-2">
        {rows.map((row) => (
          <UnmatchedItem
            key={row.id}
            row={row}
            eventId={eventId}
            people={people}
            onDone={() => {
              qc.invalidateQueries({ queryKey: ['event-unmatched', eventId] })
              qc.invalidateQueries({ queryKey: ['event-registrations', eventId] })
            }}
          />
        ))}
      </ul>
    </section>
  )
}

function UnmatchedItem({ row, eventId, people, onDone }: {
  row: UnmatchedRow
  eventId: string
  people: EventRegistration[]
  onDone: () => void
}) {
  const { t } = useLanguage()
  const [target, setTarget] = useState('')
  const decide = useMutation({
    mutationFn: (d: Decision) =>
      apiClient(`/api/admin/calendar/${eventId}/unmatched/${row.id}`, { method: 'POST', body: JSON.stringify(d) }),
    onSuccess: onDone,
  })
  const open = row.status === 'new'

  return (
    <li
      data-testid="unmatched-row"
      className="rounded-container border p-3 space-y-2"
      style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-card)' }}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="min-w-0">
          <p className="text-sm font-medium break-words" style={{ color: 'var(--text-primary)' }}>{row.name}</p>
          <p className="text-xs break-all" style={{ color: 'var(--text-secondary)' }}>{row.email ?? t('admin.hub.unmatched.noEmail')}</p>
        </div>
        <p className="text-xs tabular-nums shrink-0" style={{ color: 'var(--text-secondary)' }}>
          {row.minutes} {t('admin.hub.unmatched.min')}
          {!open && <> · {t(`admin.hub.unmatched.status.${row.status}` as TranslationKey)}</>}
        </p>
      </div>
      {open && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-full sm:w-56">
            <Select value={target} onValueChange={setTarget}>
              <SelectTrigger aria-label={t('admin.hub.unmatched.attachTo')}>
                <SelectValue placeholder={t('admin.hub.unmatched.attachTo')} />
              </SelectTrigger>
              <SelectContent>
                {people.map((p) => <SelectItem key={p.id} value={p.id}>{p.registrant}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <button
            type="button"
            disabled={decide.isPending || target === ''}
            onClick={() => decide.mutate({ action: 'attach', admissionId: target })}
            className={BUTTON}
            style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
          >
            {t('admin.hub.unmatched.attach')}
          </button>
          <button
            type="button"
            disabled={decide.isPending}
            onClick={() => decide.mutate({ action: 'walk_in' })}
            className={BUTTON}
            style={{ borderColor: 'var(--border-default)', color: 'var(--text-primary)' }}
          >
            {t('admin.hub.unmatched.walkIn')}
          </button>
          <button
            type="button"
            disabled={decide.isPending}
            onClick={() => decide.mutate({ action: 'ignore' })}
            className={BUTTON}
            style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
          >
            {t('admin.hub.unmatched.ignore')}
          </button>
        </div>
      )}
      {decide.isError && (
        <p role="alert" className="text-xs" style={{ color: 'var(--status-alert-fg)' }}>{t('admin.hub.unmatched.error')}</p>
      )}
    </li>
  )
}
