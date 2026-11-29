'use client'

import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/lib/apiClient'
import { formatCurrency } from '@/lib/format'
import { useLanguage } from '@/lib/hooks/useLanguage'
import { fetchJson } from '@/lib/utils/fetchJson'
import type { EventPrice, PriceChange } from '@/lib/server/tickets/price'

const INPUT_STYLE = {
  borderColor: 'var(--border-default)',
  color: 'var(--text-primary)',
  backgroundColor: 'var(--bg-card)',
}

/** "5", "5,50" or "5.50" to cents; null when it is not a price above zero. */
function toCents(value: string): number | null {
  const normalised = value.trim().replace(',', '.')
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(normalised)) return null
  const cents = Math.round(Number(normalised) * 100)
  return cents > 0 ? cents : null
}

/**
 * 2611-DEV-860 (ADR-020): the price exception for one event, inside its edit
 * drawer. Saved on its own, apart from the event form.
 */
export function EventPriceBox({ eventId }: { eventId: string }) {
  const { t } = useLanguage()
  const queryClient = useQueryClient()
  const key = ['admin-event-price', eventId]
  const { data: price } = useQuery<EventPrice>({ queryKey: key, queryFn: () => apiClient<EventPrice>(`/api/admin/calendar/${eventId}/price`) })
  const [input, setInput] = useState('')

  const change = useMutation({
    mutationFn: (body: PriceChange) =>
      fetchJson<EventPrice>(`/api/admin/calendar/${eventId}/price`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    onSuccess: (next) => {
      queryClient.setQueryData(key, next)
      setInput('')
    },
  })

  if (price === undefined || price.reason === 'not_ticketed') return null
  const cents = toCents(input)
  const current =
    price.reason === 'series'
      ? price.series_price_cents === null
        ? t('admin.price.seriesNone')
        : t('admin.price.series').replace('{{price}}', formatCurrency(price.series_price_cents / 100))
      : price.state.kind === 'paid'
        ? t('admin.price.paid').replace('{{price}}', formatCurrency(price.state.price_cents / 100))
        : price.state.kind === 'free'
          ? t('admin.price.free')
          : t('admin.price.none')

  return (
    <section className="mb-6 rounded-xl border p-4 space-y-3" style={{ borderColor: 'var(--border-default)' }} aria-labelledby="event-price-title">
      <h3 id="event-price-title" className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{t('admin.price.title')}</h3>
      <p className="text-sm" style={{ color: 'var(--text-primary)' }}>{current}</p>
      {price.reason === 'ended' && <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('admin.price.ended')}</p>}
      {price.editable && (
        <>
          <form
            className="flex flex-col gap-2 sm:flex-row sm:items-end"
            onSubmit={(e) => {
              e.preventDefault()
              if (cents !== null && !change.isPending) change.mutate({ kind: 'paid', price_cents: cents })
            }}
          >
            <div className="min-w-0 sm:flex-1">
              <label htmlFor="event-price" className="text-xs mb-1 block" style={{ color: 'var(--text-secondary)' }}>{t('admin.price.input')}</label>
              <input id="event-price" inputMode="decimal" maxLength={7} value={input} onChange={(e) => setInput(e.target.value)}
                className="w-full border rounded-xl px-3 py-2.5 text-sm" style={INPUT_STYLE} />
            </div>
            <button type="submit" disabled={cents === null || change.isPending}
              className="px-4 py-2.5 rounded-xl text-sm font-semibold text-on-accent disabled:opacity-40 hover:opacity-90 transition-opacity"
              style={{ backgroundColor: 'var(--brand-crimson)' }}>
              {t('admin.price.save')}
            </button>
          </form>
          {price.state.kind !== 'free' && (
            <button type="button" disabled={change.isPending} onClick={() => change.mutate({ kind: 'free' })}
              className="w-full sm:w-auto px-4 py-2.5 rounded-xl text-sm font-semibold border transition-colors hover:bg-hover-surface disabled:opacity-40"
              style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}>
              {t('admin.price.makeFree')}
            </button>
          )}
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{t('admin.price.note')}</p>
        </>
      )}
      {change.isError && <p className="text-sm" style={{ color: 'var(--status-alert-fg)' }} role="alert">{t('admin.price.error')}</p>}
    </section>
  )
}
