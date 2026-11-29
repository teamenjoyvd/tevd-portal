'use client'

import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from '@/lib/toast'
import { useLanguage } from '@/lib/hooks/useLanguage'
import { fetchJson } from '@/lib/utils/fetchJson'

// ── Types ────────────────────────────────────────────────────────

export type Trip = { id: string; title: string; destination: string; start_date: string }

export type TripRegistration = {
  id: string
  status: 'pending' | 'approved' | 'denied'
  created_at: string
  trip_id: string
  profile: { id: string; first_name: string; last_name: string; abo_number: string | null } | null
  trip: Trip | null
}

// ── Helpers ──────────────────────────────────────────────────────

const STATUS_BADGE: Record<string, string> = {
  pending:  'bg-status-pending-bg text-status-pending-fg border border-status-pending-fg/30',
  approved: 'bg-status-success-bg text-status-success-fg border border-status-success-fg/50',
  denied:   'bg-brand-crimson/10 text-status-alert-fg border border-status-alert-fg/30',
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

function CollapsibleResolved({ children, count }: { children: React.ReactNode; count: number }) {
  const { t } = useLanguage()
  const [open, setOpen] = useState(false)
  if (count === 0) return null
  return (
    <div className="mt-6">
      <button
        onClick={() => setOpen(o => !o)}
        className="flex items-center gap-2 text-xs font-semibold tracking-widest uppercase mb-3 hover:opacity-70 transition-opacity"
        style={{ color: 'var(--text-secondary)' }}
      >
        <span>{t('admin.approval.trips.resolvedCollapsible').replace('{{count}}', String(count))}</span>
        <svg
          width="14" height="14" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
          style={{ transform: open ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform 0.2s' }}
        >
          <polyline points="6 9 12 15 18 9"/>
        </svg>
      </button>
      {open && <div className="space-y-2">{children}</div>}
    </div>
  )
}

// ── Component: Trip Registrations ──────────────────────────────────

export function TripRegistrationsTab() {
  const { t } = useLanguage()
  const qc = useQueryClient()
  const [filterTripId, setFilterTripId] = useState<string>('all')

  const { data: registrations = [], isLoading } = useQuery<TripRegistration[]>({
    queryKey: ['registrations', 'all'],
    queryFn: () => fetchJson<TripRegistration[]>('/api/admin/registrations'),
  })

  const trips = Array.from(
    new Map(registrations.map(r => [r.trip_id, r.trip]).filter((entry): entry is [string, Trip] => entry[1] !== null)).values()
  )

  const updateMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'approved' | 'denied' }) =>
      fetch(`/api/admin/registrations/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      }).then(async r => {
        const body = await r.json().catch(() => ({}))
        if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`)
        return body
      }),
    onMutate: async ({ id, status }) => {
      await qc.cancelQueries({ queryKey: ['registrations', 'all'] })
      const prev = qc.getQueryData<TripRegistration[]>(['registrations', 'all'])
      qc.setQueryData<TripRegistration[]>(['registrations', 'all'], old =>
        old?.map(r => r.id === id ? { ...r, status } : r)
      )
      return { prev }
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(['registrations', 'all'], ctx.prev)
      toast.error('Failed to update registration. Please try again.')
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['registrations', 'all'] })
      qc.invalidateQueries({ queryKey: ['notifications'] })
    },
  })

  const filtered = filterTripId === 'all'
    ? registrations
    : registrations.filter(r => r.trip_id === filterTripId)

  const pending  = filtered.filter(r => r.status === 'pending')
  const resolved = filtered.filter(r => r.status !== 'pending')
  const tripTitle = (r: TripRegistration) => r.trip?.title ?? r.trip_id

  return (
    <div>
      {trips.length > 1 && (
        <div className="flex gap-2 overflow-x-auto pb-1 mb-5" style={{ scrollbarWidth: 'none' }}>
          <button
            onClick={() => setFilterTripId('all')}
            className="px-3 py-1.5 rounded-lg text-xs font-medium transition-colors flex-shrink-0"
            style={{
              backgroundColor: filterTripId === 'all' ? 'var(--text-primary)' : 'var(--hover-surface)',
              color: filterTripId === 'all' ? 'var(--bg-global)' : 'var(--text-secondary)',
            }}
          >
            {t('admin.approval.trips.btn.allTrips')}
          </button>
          {trips.map(trip => (
            <button
              key={trip.id}
              onClick={() => setFilterTripId(trip.id)}
              className="px-3 py-1.5 rounded-lg text-xs font-medium transition-colors max-w-[200px] truncate flex-shrink-0"
              style={{
                backgroundColor: filterTripId === trip.id ? 'var(--text-primary)' : 'var(--hover-surface)',
                color: filterTripId === trip.id ? 'var(--bg-global)' : 'var(--text-secondary)',
              }}
            >
              {trip.title}
            </button>
          ))}
        </div>
      )}

      <p className="text-xs font-semibold tracking-widest uppercase mb-3" style={{ color: 'var(--text-secondary)' }}>
        {t('admin.approval.trips.pendingTitle').replace('{{count}}', String(pending.length))}
      </p>

      {isLoading ? (
        <div className="space-y-2">
          {[...Array(3)].map((_, i) => <div key={i} className="h-16 bg-hover-surface rounded-container animate-pulse" />)}
        </div>
      ) : pending.length === 0 ? (
        <div className="rounded-container border px-5 py-8 text-center" style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-default)' }}>
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>{t('admin.approval.trips.noPending')}</p>
        </div>
      ) : (
        <div className="space-y-2">
          {pending.map(r => (
            <div key={r.id} className="rounded-container border px-4 py-3.5 flex flex-col gap-3 sm:flex-row sm:items-center" style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-default)' }}>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                  {r.profile?.first_name} {r.profile?.last_name}
                  {r.profile?.abo_number && (
                    <span className="font-normal text-xs ml-1.5" style={{ color: 'var(--text-secondary)' }}>
                      {r.profile.abo_number}
                    </span>
                  )}
                </p>
                <p className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                  {tripTitle(r)} · {formatDate(r.created_at)}
                </p>
              </div>
              <div className="flex gap-2 sm:flex-shrink-0">
                <button
                  onClick={() => updateMutation.mutate({ id: r.id, status: 'approved' })}
                  disabled={updateMutation.isPending}
                  className="flex-1 sm:flex-none px-4 py-1.5 rounded-lg text-sm font-medium text-on-accent disabled:opacity-50 transition-opacity"
                  style={{ backgroundColor: 'var(--brand-teal)' }}
                >
                  {t('admin.approval.verify.btn.approve')}
                </button>
                <button
                  onClick={() => updateMutation.mutate({ id: r.id, status: 'denied' })}
                  disabled={updateMutation.isPending}
                  className="flex-1 sm:flex-none px-4 py-1.5 rounded-lg text-sm font-medium disabled:opacity-50 transition-opacity"
                  style={{ backgroundColor: 'var(--hover-surface)', color: 'var(--text-primary)' }}
                >
                  {t('admin.approval.verify.btn.deny')}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <CollapsibleResolved count={resolved.length}>
        {resolved.map(r => (
          <div key={r.id} className="rounded-container border px-4 py-3 flex items-center justify-between gap-3" style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-default)' }}>
            <div className="min-w-0">
              <p className="text-sm" style={{ color: 'var(--text-primary)' }}>
                {r.profile?.first_name} {r.profile?.last_name}
              </p>
              <p className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                {tripTitle(r)}
              </p>
            </div>
            <span className={`text-xs px-2.5 py-1 rounded-control font-medium flex-shrink-0 ${STATUS_BADGE[r.status]}`}>
              {r.status}
            </span>
          </div>
        ))}
      </CollapsibleResolved>
    </div>
  )
}
